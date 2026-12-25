import { defineAction } from "astro:actions";
import { z } from "zod";
import { env } from "cloudflare:workers";
import { nanoid } from "@/lib/nanoid";
import {
  R2,
  getSignedUrl,
  uploadSingleFile,
  copySingleFile,
  deleteSingleFile,
  R2_NOVELS_BUCKET,
  R2_ASSETS_BUCKET,
} from "@/lib/r2";
import { getChapterAudioKey } from "@/lib/file";
import {
  PutObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
  type ObjectIdentifier,
  type _Object,
} from "@aws-sdk/client-s3";
import { db } from "@/lib/db";
import { chapter as chapterSchema, novel } from "@/db/schema";
import { eq, and, asc, desc, count, sql } from "drizzle-orm";

// Helper for admin verification
async function getAuthenticatedAdmin(locals: App.Locals) {
  const { user } = locals;
  const email = user?.email;
  const adminEmails = (env.ADMIN_EMAILS ?? "").split(",");

  if (!email || !adminEmails.includes(email || "")) {
    throw new Error("Unauthorized");
  }

  return user;
}

async function deleteObjectsByPrefix(bucket: string, prefix: string) {
  let deletedCount = 0;
  let continuationToken: string | undefined = undefined;

  do {
    const listResponse = await R2.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    const objects = listResponse.Contents;

    if (!objects || objects.length === 0) {
      break;
    }

    const deleteKeys: ObjectIdentifier[] = objects
      .map((obj: _Object) => ({ Key: obj.Key }))
      .filter((key): key is ObjectIdentifier => !!key.Key);

    if (deleteKeys.length === 0) {
      break;
    }

    const deleteResponse = await R2.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: deleteKeys,
          Quiet: true,
        },
      }),
    );

    if (deleteResponse.Errors && deleteResponse.Errors.length > 0) {
      throw new Error(
        `Failed to delete some objects. First error: ${deleteResponse.Errors[0].Key} - ${deleteResponse.Errors[0].Code}`,
      );
    }

    deletedCount += deleteKeys.length;
    continuationToken = listResponse.NextContinuationToken;
  } while (continuationToken);

  return deletedCount;
}

export const chapterManagement = {
  // 上传单独章节文件
  uploadChapterFile: defineAction({
    accept: "form",
    input: z.object({
      file: z.instanceof(File),
    }),
    handler: async ({ file }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const uuid = nanoid();
      const tempFileKey = `temp/${uuid}.txt`;

      const { error } = await uploadSingleFile({
        file,
        fileKey: tempFileKey,
        fileType: "text/plain",
        bucket: R2_NOVELS_BUCKET,
        cacheControl: "public, max-age=31536000, immutable",
      });

      if (error) {
        console.error(error);
        throw new Error("Failed to upload file to R2");
      }

      return { fileKey: tempFileKey };
    },
  }),

  // 复制临时章节文件到小说目录
  copyChapterFile: defineAction({
    accept: "json",
    input: z.object({
      bucket: z.string(),
      source: z.string(),
      destination: z.string(),
      contentType: z.string(),
      cacheControl: z.string().optional(),
    }),
    handler: async (input, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const { error } = await copySingleFile(input);

      if (error) {
        throw new Error("Failed to copy chapter from temp");
      }

      return { success: true };
    },
  }),

  // 删除章节文件
  deleteChapterFile: defineAction({
    accept: "json",
    input: z.object({
      fileKey: z.string(),
    }),
    handler: async ({ fileKey }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const { error } = await deleteSingleFile(fileKey, R2_NOVELS_BUCKET);

      if (error) {
        throw new Error("Failed to delete R2 file");
      }

      return { success: true };
    },
  }),

  // 生成章节上传的预签名 URL
  generateChapterUploadUrls: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
      chapterDetails: z.array(
        z.object({
          filename: z.string(),
          contentType: z.string(),
        }),
      ),
    }),
    handler: async ({ novelId, chapterDetails }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      try {
        const urlPromises = chapterDetails.map((detail) => {
          const uniqueKey = `${novelId}/${detail.filename}`;

          const command = new PutObjectCommand({
            Bucket: R2_NOVELS_BUCKET,
            Key: uniqueKey,
            ContentType: "text/plain",
          });

          return getSignedUrl(R2, command, { expiresIn: 12000 }).then(
            (presignedUrl) => ({
              presignedUrl,
              file_key: uniqueKey,
              filename: detail.filename,
            }),
          );
        });

        const urls = await Promise.all(urlPromises);
        return { urls };
      } catch (error) {
        console.error(error);
        throw new Error("Failed to generate presigned URLs");
      }
    },
  }),

  // 保存章节元数据到数据库 (批量插入)
  saveChapterMetadata: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
      chaptersData: z.array(
        z.object({
          id: z.string().optional(),
          novelId: z.string(),
          number: z.number(),
          title: z.string(),
          wordCount: z.number().default(0),
          fileKey: z.string(),
          published: z.boolean().default(false),
          publishedAt: z.union([z.date(), z.string(), z.number()]).optional(),
        }),
      ),
    }),
    handler: async ({ novelId, chaptersData }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const existingChapters = await db
        .select({
          number: chapterSchema.number,
          audioFileKey: chapterSchema.audioFileKey,
        })
        .from(chapterSchema)
        .where(eq(chapterSchema.novelId, novelId));
      const existingAudioByNumber = new Map(
        existingChapters.map((chapter) => [chapter.number, chapter.audioFileKey]),
      );
      const nextNumbers = new Set(chaptersData.map((chapter) => chapter.number));

      // 先删除小说关联的所有旧章节数据
      try {
        await db
          .delete(chapterSchema)
          .where(eq(chapterSchema.novelId, novelId));
      } catch (e) {
        const errorMsg = e instanceof Error ? e.message : String(e);
        throw new Error(`Failed to delete existing chapters: ${errorMsg}`);
      }

      const mappedData = chaptersData.map((c) => ({
        ...c,
        audioFileKey: existingAudioByNumber.get(c.number) ?? null,
        publishedAt: c.publishedAt ? new Date(c.publishedAt) : new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      const BATCH_SIZE = 5;
      const allStatements = [];

      for (let i = 0; i < mappedData.length; i += BATCH_SIZE) {
        const batch = mappedData.slice(i, i + BATCH_SIZE);
        allStatements.push(
          db.insert(chapterSchema).values(batch).onConflictDoNothing(),
        );
      }

      if (allStatements.length > 0) {
        try {
          await db.batch(allStatements as any);

          // 更新小说的章节数量
          await db
            .update(novel)
            .set({
              chapterCount: chaptersData.length,
              updatedAt: new Date(),
            })
            .where(eq(novel.id, novelId));
        } catch (e) {
          const errorMsg = e instanceof Error ? e.message : String(e);
          throw new Error(`Database transaction failed: ${errorMsg}`);
        }
      }

      const removedAudioKeys = existingChapters
        .filter(
          (chapter) =>
            chapter.audioFileKey && !nextNumbers.has(chapter.number),
        )
        .map((chapter) => chapter.audioFileKey)
        .filter((key): key is string => !!key);

      await Promise.all(
        removedAudioKeys.map((fileKey) =>
          deleteSingleFile(fileKey, R2_ASSETS_BUCKET),
        ),
      );
    },
  }),

  // 递归删除 R2 存储桶中指定前缀下的所有对象
  deleteChapterFiles: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
    }),
    handler: async ({ novelId }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const finalPrefix = `${novelId}/`;

      try {
        const deletedCount = await deleteObjectsByPrefix(
          R2_NOVELS_BUCKET,
          finalPrefix,
        );
        return { success: true, deletedCount };
      } catch (e) {
        const error =
          e instanceof Error
            ? e.message
            : "An unknown error occurred during R2 deletion.";
        console.error(`R2 Deletion failed for prefix ${finalPrefix}:`, error);
        throw new Error(error);
      }
    },
  }),

  deleteNovelAudioFiles: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
    }),
    handler: async ({ novelId }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const prefix = `audio/${novelId}/`;

      try {
        const deletedCount = await deleteObjectsByPrefix(
          R2_ASSETS_BUCKET,
          prefix,
        );
        return { success: true, deletedCount };
      } catch (e) {
        const error =
          e instanceof Error
            ? e.message
            : "An unknown error occurred during audio deletion.";
        console.error(`R2 audio deletion failed for prefix ${prefix}:`, error);
        throw new Error(error);
      }
    },
  }),

  generateChapterAudioUploadUrls: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
      chapters: z.array(
        z.object({
          filename: z.string(),
          number: z.number(),
        }),
      ),
    }),
    handler: async ({ novelId, chapters }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const existingChapters = await db
        .select({
          id: chapterSchema.id,
          number: chapterSchema.number,
        })
        .from(chapterSchema)
        .where(eq(chapterSchema.novelId, novelId));
      const chapterByNumber = new Map(
        existingChapters.map((chapter) => [chapter.number, chapter]),
      );

      const unmatched: string[] = [];
      const urls = [];

      for (const item of chapters) {
        const chapter = chapterByNumber.get(item.number);
        if (!chapter) {
          unmatched.push(item.filename);
          continue;
        }

        const fileKey = getChapterAudioKey(novelId, chapter.number);
        const command = new PutObjectCommand({
          Bucket: R2_ASSETS_BUCKET,
          Key: fileKey,
          ContentType: "audio/mpeg",
        });
        const presignedUrl = await getSignedUrl(R2, command, {
          expiresIn: 12000,
        });

        urls.push({
          filename: item.filename,
          chapterId: chapter.id,
          number: chapter.number,
          fileKey,
          presignedUrl,
        });
      }

      return { urls, unmatched };
    },
  }),

  bindChapterAudio: defineAction({
    accept: "json",
    input: z.object({
      chapterId: z.string(),
      audioFileKey: z.string(),
    }),
    handler: async ({ chapterId, audioFileKey }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const targetChapter = await db
        .select()
        .from(chapterSchema)
        .where(eq(chapterSchema.id, chapterId))
        .get();

      if (!targetChapter) {
        throw new Error("章节不存在");
      }

      const expectedKey = getChapterAudioKey(
        targetChapter.novelId,
        targetChapter.number,
      );
      if (audioFileKey !== expectedKey) {
        throw new Error("音频文件路径无效");
      }

      await db
        .update(chapterSchema)
        .set({
          audioFileKey,
          updatedAt: new Date(),
        })
        .where(eq(chapterSchema.id, chapterId));

      return { success: true, audioFileKey };
    },
  }),

  deleteChapterAudio: defineAction({
    accept: "json",
    input: z.object({
      chapterId: z.string(),
    }),
    handler: async ({ chapterId }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const targetChapter = await db
        .select()
        .from(chapterSchema)
        .where(eq(chapterSchema.id, chapterId))
        .get();

      if (!targetChapter) {
        throw new Error("章节不存在");
      }

      if (targetChapter.audioFileKey) {
        await deleteSingleFile(targetChapter.audioFileKey, R2_ASSETS_BUCKET);
      }

      await db
        .update(chapterSchema)
        .set({
          audioFileKey: null,
          updatedAt: new Date(),
        })
        .where(eq(chapterSchema.id, chapterId));

      return { success: true };
    },
  }),

  // 获取小说章节
  getNovelChapters: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
      page: z.number().min(1).default(1),
      pageSize: z.number().min(1).max(500).default(10),
    }),
    handler: async (input, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const { novelId, page, pageSize } = input;

      try {
        const [chaptersData, totalCount] = await Promise.all([
          db
            .select()
            .from(chapterSchema)
            .where(eq(chapterSchema.novelId, novelId))
            .orderBy(asc(chapterSchema.number))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
          db
            .select({ count: count() })
            .from(chapterSchema)
            .where(eq(chapterSchema.novelId, novelId))
            .get(),
        ]);

        return {
          chapters: chaptersData,
          totalCount: totalCount?.count || 0,
          error: null,
        };
      } catch (e) {
        const errorMsg = e instanceof Error ? e.message : "Unknown error";
        return {
          chapters: [],
          totalCount: 0,
          error: `Failed to fetch chapters: ${errorMsg}`,
        };
      }
    },
  }),
  // 更新章节状态
  updateChapterStatus: defineAction({
    accept: "json",
    input: z.object({
      chapterId: z.string(),
      published: z.boolean(),
    }),
    handler: async ({ chapterId, published }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      await db
        .update(chapterSchema)
        .set({ published, updatedAt: new Date() })
        .where(eq(chapterSchema.id, chapterId));

      return { success: true };
    },
  }),
  // 添加单个章节
  addChapter: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
      number: z.number(),
      title: z.string(),
      wordCount: z.number().default(0),
      fileKey: z.string(),
      published: z.boolean().default(true),
      publishedAt: z.union([z.date(), z.string(), z.number()]).optional(),
    }),
    handler: async (input, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const { novelId, ...chapterData } = input;

      try {
        await db.insert(chapterSchema).values({
          ...chapterData,
          novelId,
          publishedAt: chapterData.publishedAt
            ? new Date(chapterData.publishedAt)
            : new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        // 更新小说的章节数量 (直接加 1)
        await db
          .update(novel)
          .set({
            chapterCount: sql`${novel.chapterCount} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(novel.id, novelId));

        return { success: true };
      } catch (e) {
        const errorMsg = e instanceof Error ? e.message : String(e);
        throw new Error(`Failed to add chapter: ${errorMsg}`);
      }
    },
  }),
  // 删除单个章节
  deleteChapter: defineAction({
    accept: "json",
    input: z.object({
      chapterId: z.string(),
    }),
    handler: async ({ chapterId }, { locals, cache }) => {
      await getAuthenticatedAdmin(locals);

      const targetChapter = await db
        .select()
        .from(chapterSchema)
        .where(eq(chapterSchema.id, chapterId))
        .get();

      if (!targetChapter) {
        throw new Error("章节不存在");
      }

      if (targetChapter.fileKey) {
        await deleteSingleFile(targetChapter.fileKey, R2_NOVELS_BUCKET);
      }

      if (targetChapter.audioFileKey) {
        await deleteSingleFile(targetChapter.audioFileKey, R2_ASSETS_BUCKET);
      }

      await db.delete(chapterSchema).where(eq(chapterSchema.id, chapterId));

      // 删除章节后，直接将小说表的章节数量减1
      await db
        .update(novel)
        .set({
          chapterCount: sql`${novel.chapterCount} - 1`,
          updatedAt: new Date(),
        })
        .where(eq(novel.id, targetChapter.novelId));

      return { success: true };
    },
  }),
  // 检查章节是否存在
  checkChapterExists: defineAction({
    accept: "json",
    input: z.object({
      novelId: z.string(),
      number: z.number(),
    }),
    handler: async ({ novelId, number }, { locals }) => {
      await getAuthenticatedAdmin(locals);

      const existingChapter = await db
        .select({ id: chapterSchema.id })
        .from(chapterSchema)
        .where(
          and(
            eq(chapterSchema.novelId, novelId),
            eq(chapterSchema.number, number),
          ),
        )
        .get();

      return { exists: !!existingChapter };
    },
  }),
};
