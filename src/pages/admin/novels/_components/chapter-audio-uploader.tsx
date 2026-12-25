"use client";

import { useCallback, useRef, useState, type ChangeEvent } from "react";
import { Upload } from "lucide-react";
import JSZip from "jszip";
import pLimit from "p-limit";
import { actions } from "astro:actions";
import { parseChapterNumberFromFilename } from "@/lib/file";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

const MAX_CONCURRENT_UPLOADS = 5;
const AUDIO_CONTENT_TYPE = "audio/mpeg";

function getFileNameFromPath(fullPath: string) {
  const lastSlash = fullPath.lastIndexOf("/");
  const lastBackslash = fullPath.lastIndexOf("\\");
  const lastSeparatorIndex = Math.max(lastSlash, lastBackslash);
  return lastSeparatorIndex !== -1
    ? fullPath.substring(lastSeparatorIndex + 1)
    : fullPath;
}

export async function uploadChapterAudioFile({
  novelId,
  chapterNumber,
  file,
}: {
  novelId: string;
  chapterNumber: number;
  file: File;
}) {
  if (!file.name.toLowerCase().endsWith(".mp3")) {
    throw new Error("请上传有效的 .mp3 文件");
  }

  const urlsRes = await actions.chapterManagement.generateChapterAudioUploadUrls(
    {
      novelId,
      chapters: [{ filename: file.name, number: chapterNumber }],
    },
  );

  if (urlsRes.error || !urlsRes.data?.urls?.[0]) {
    throw new Error(urlsRes.error?.message || "生成音频上传地址失败");
  }

  const urlData = urlsRes.data.urls[0];
  const response = await fetch(urlData.presignedUrl, {
    method: "PUT",
    body: file,
    headers: {
      "Content-Type": AUDIO_CONTENT_TYPE,
    },
  });

  if (!response.ok) {
    throw new Error(`音频上传失败: ${response.statusText}`);
  }

  const bindRes = await actions.chapterManagement.bindChapterAudio({
    chapterId: urlData.chapterId,
    audioFileKey: urlData.fileKey,
  });

  if (bindRes.error) {
    throw new Error(bindRes.error.message || "保存音频信息失败");
  }

  return urlData.fileKey;
}

export function ChapterAudioUploader({
  novelId,
  onUploadSuccess,
}: {
  novelId: string;
  onUploadSuccess?: (count: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState("未选择文件");
  const [progress, setProgress] = useState(0);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setFile(e.target.files[0]);
      setStatus(`已选择文件：${e.target.files[0].name}`);
      setProgress(0);
    } else {
      setFile(null);
      setStatus("未选择文件");
      setProgress(0);
    }
  };

  const handleUpload = useCallback(async () => {
    if (!file || (!file.name.toLowerCase().endsWith(".zip") && file.type !== "application/zip")) {
      setStatus("请选择 .ZIP 文件");
      return;
    }

    const limit = pLimit(MAX_CONCURRENT_UPLOADS);

    try {
      setStatus("处理中, 开始解压...");
      setProgress(10);

      const zip = new JSZip();
      const loadedZip = await zip.loadAsync(file);
      const zipEntries = Object.entries(loadedZip.files).filter(
        ([relativePath, entry]) =>
          !entry.dir &&
          !relativePath.startsWith("__MACOSX/") &&
          getFileNameFromPath(relativePath).toLowerCase().endsWith(".mp3"),
      );

      if (zipEntries.length === 0) {
        throw new Error("压缩包中没有 MP3 文件");
      }

      const filesByNumber = new Map<
        number,
        { filename: string; file: File }
      >();
      const duplicateNumbers: number[] = [];
      const invalidFiles: string[] = [];

      for (const [relativePath, entry] of zipEntries) {
        const filename = getFileNameFromPath(relativePath);
        const number = parseChapterNumberFromFilename(filename);
        if (number === null) {
          invalidFiles.push(filename);
          continue;
        }

        if (filesByNumber.has(number)) {
          duplicateNumbers.push(number);
        }

        const blob = await entry.async("blob");
        filesByNumber.set(number, {
          filename,
          file: new File([blob], filename, { type: AUDIO_CONTENT_TYPE }),
        });
      }

      const chapterRequests = Array.from(filesByNumber.entries()).map(
        ([number, item]) => ({
          filename: item.filename,
          number,
        }),
      );

      if (chapterRequests.length === 0) {
        throw new Error("没有可匹配章节号的 MP3 文件");
      }

      setStatus("处理中, 生成预签名URL...");
      setProgress(20);

      const urlsRes =
        await actions.chapterManagement.generateChapterAudioUploadUrls({
          novelId,
          chapters: chapterRequests,
        });

      if (urlsRes.error || !urlsRes.data) {
        throw new Error(urlsRes.error?.message || "生成预签名URL失败");
      }

      const { urls, unmatched } = urlsRes.data;
      const failedFiles: string[] = [];
      let successCount = 0;

      setStatus("处理中, 上传音频文件...");

      await Promise.all(
        urls.map((urlData) =>
          limit(async () => {
            try {
              const source = filesByNumber.get(urlData.number);
              if (!source) {
                throw new Error(`${urlData.filename} 文件丢失`);
              }

              const response = await fetch(urlData.presignedUrl, {
                method: "PUT",
                body: source.file,
                headers: {
                  "Content-Type": AUDIO_CONTENT_TYPE,
                },
              });

              if (!response.ok) {
                throw new Error(`上传失败: ${response.statusText}`);
              }

              const bindRes = await actions.chapterManagement.bindChapterAudio({
                chapterId: urlData.chapterId,
                audioFileKey: urlData.fileKey,
              });

              if (bindRes.error) {
                throw new Error(bindRes.error.message || "保存音频信息失败");
              }

              successCount += 1;
            } catch (error) {
              console.error(`音频 ${urlData.filename} 上传失败:`, error);
              failedFiles.push(urlData.filename);
            } finally {
              const completed = successCount + failedFiles.length;
              setProgress(20 + Math.floor((completed / urls.length) * 70));
              setStatus(
                `处理中, 已处理 ${completed} 个音频，共 ${urls.length} 个...`,
              );
            }
          }),
        ),
      );

      setProgress(100);

      const notes = [
        `${successCount} 个成功`,
        failedFiles.length > 0 ? `${failedFiles.length} 个失败` : null,
        unmatched.length > 0 ? `${unmatched.length} 个未匹配章节` : null,
        invalidFiles.length > 0 ? `${invalidFiles.length} 个文件名无效` : null,
        duplicateNumbers.length > 0
          ? `重复章节号已覆盖: ${[...new Set(duplicateNumbers)].join(", ")}`
          : null,
      ].filter(Boolean);

      const detailParts = [
        failedFiles.length > 0 ? `失败: [${failedFiles.join(", ")}]` : null,
        unmatched.length > 0 ? `未匹配: [${unmatched.join(", ")}]` : null,
        invalidFiles.length > 0 ? `无效: [${invalidFiles.join(", ")}]` : null,
      ].filter(Boolean);

      setStatus(
        `${failedFiles.length > 0 || unmatched.length > 0 ? "部分完成" : "成功"}! ${notes.join("，")}${
          detailParts.length > 0 ? `。${detailParts.join("；")}` : ""
        }`,
      );

      setFile(null);
      if (inputRef.current) {
        inputRef.current.value = "";
      }

      if (successCount > 0) {
        onUploadSuccess?.(successCount);
      }
    } catch (error) {
      console.error(error);
      setStatus(
        error instanceof Error ? error.message : "上传失败，请查看控制台",
      );
      setProgress(0);
    }
  }, [file, novelId, onUploadSuccess]);

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>章节音频上传</CardTitle>
        <CardDescription>
          请上传包含 MP3 的 .zip
          压缩包。文件名需以章节号开头，例如 0001.mp3 或
          12_Chapter_Title.mp3。已存在的音频会被覆盖，未包含在压缩包中的章节音频保持不变。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Input
            ref={inputRef}
            id="chapter-audio"
            type="file"
            accept=".zip"
            onChange={handleFileChange}
          />
          <p className="text-sm text-primary">状态：{status}</p>
          {status.includes("处理中") && progress > 0 && progress < 100 && (
            <progress value={progress} max="100" className="w-full">
              {progress}%
            </progress>
          )}
        </div>
        <Button
          className="gap-1"
          disabled={!file || status.includes("处理中")}
          onClick={handleUpload}
        >
          <Upload size="16" />
          上传音频
        </Button>
      </CardContent>
    </Card>
  );
}
