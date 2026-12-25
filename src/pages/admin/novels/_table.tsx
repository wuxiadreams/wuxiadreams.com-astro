import { useState } from "react";
import { useStore } from "@nanostores/react";
import {
  RefreshCcw,
  RefreshCw,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Check,
  X,
  Pin,
  LineChart,
} from "lucide-react";
import { useDebounce } from "use-debounce";
import { useQuery, useMutation } from "@tanstack/react-query";
import { reactQueryClient } from "@/stores/query";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import DeleteNovelDialog from "./_delete";
import NovelActions from "./_actions";
import type { NovelListResponse, NovelType } from "@/pages/api/novels";
import { toast } from "sonner";

export default function NovelTable() {
  const [currentPage, setCurrentPage] = useState(1);
  const [jumpPage, setJumpPage] = useState("");
  const pageSize = 10;
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery] = useDebounce(searchQuery, 1000);
  const [sortBy, setSortBy] = useState<"createdAt" | "title" | "chapterCount">(
    "createdAt",
  );
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [publishedFilter, setPublishedFilter] = useState<
    "all" | "true" | "false"
  >("all");
  const [chapterUploadFilter, setChapterUploadFilter] = useState<
    "all" | "uploaded" | "notUploaded" | "audioEnabled" | "audioDisabled"
  >("all");
  const [isStatsLoading, setIsStatsLoading] = useState(false);
  const [statsDialogOpen, setStatsDialogOpen] = useState(false);
  const [statsData, setStatsData] = useState<{
    total: number;
    chapterCountZero: number;
    chapterCountNonZero: number;
  } | null>(null);

  // Delete Confirmation state
  const [deletingNovel, setDeletingNovel] = useState<NovelType | null>(null);

  const params: Record<string, string> = {
    page: String(currentPage),
    pageSize: String(pageSize),
    search: debouncedSearchQuery,
    sortBy,
    sortOrder,
  };

  if (publishedFilter !== "all") {
    params.published = publishedFilter;
  }
  if (
    chapterUploadFilter === "uploaded" ||
    chapterUploadFilter === "notUploaded"
  ) {
    params.chapterUpload = chapterUploadFilter;
  } else if (chapterUploadFilter === "audioEnabled") {
    params.audioEnabled = "true";
  } else if (chapterUploadFilter === "audioDisabled") {
    params.audioEnabled = "false";
  }

  const queryString = new URLSearchParams(params).toString();
  const queryClient = useStore(reactQueryClient);
  const { data, isFetching } = useQuery(
    {
      queryKey: ["novels", params],
      queryFn: async (): Promise<NovelListResponse> => {
        const res = await fetch(`/api/novels?${queryString}`);
        return res.json();
      },
    },
    queryClient,
  );

  const syncMutation = useMutation(
    {
      mutationFn: async () => {
        const res = await fetch("/api/novels/sync", {
          method: "POST",
        });
        if (!res.ok) {
          const errorData = (await res.json()) as { error?: string };
          throw new Error(errorData.error || "同步失败");
        }
        return res.json();
      },
      onSuccess: () => {
        toast.success("小说章节数同步成功");
        queryClient.invalidateQueries({ queryKey: ["novels"] });
      },
      onError: (error) => {
        toast.error(`同步失败: ${error.message}`);
      },
    },
    queryClient,
  );

  const novels = data?.items || [];
  const meta = data?.meta || { total: 0, totalPages: 0 };
  const { total, totalPages } = meta;

  const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
    setCurrentPage(1);
  };

  const formatDate = (date: number | Date | string) => {
    return new Date(date).toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: ["novels"] });
  };

  const handlePageJump = () => {
    if (!jumpPage) return;
    const page = Number.parseInt(jumpPage, 10);
    if (Number.isNaN(page)) return;
    setCurrentPage(Math.max(1, Math.min(page, totalPages || 1)));
    setJumpPage("");
  };

  const handleShowNovelStats = async () => {
    if (isStatsLoading) return;

    setIsStatsLoading(true);
    try {
      const res = await fetch("/api/novels/stat");
      if (!res.ok) {
        const errorData = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(errorData.error || "获取小说统计失败");
      }
      const response = (await res.json()) as {
        total: number;
        chapterCountZero: number;
        chapterCountNonZero: number;
      };
      setStatsData(response);
      setStatsDialogOpen(true);
    } catch (error: any) {
      toast.error(error.message || "获取小说统计失败");
    } finally {
      setIsStatsLoading(false);
    }
  };

  const handleSort = (column: "createdAt" | "title" | "chapterCount") => {
    if (sortBy === column) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortBy(column);
      setSortOrder("desc"); // Default to descending when sorting by a new column
    }
  };

  const renderSortIcon = (column: "createdAt" | "title" | "chapterCount") => {
    if (sortBy !== column)
      return <ArrowUpDown className="ml-2 h-4 w-4 text-muted-foreground" />;
    return sortOrder === "asc" ? (
      <ArrowUp className="ml-2 h-4 w-4 text-foreground" />
    ) : (
      <ArrowDown className="ml-2 h-4 w-4 text-foreground" />
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="按小说名称、别名或 Slug 搜索..."
            value={searchQuery}
            onChange={handleSearch}
            className="w-72"
          />
          <Select
            value={publishedFilter}
            onValueChange={(value: "all" | "true" | "false") => {
              setPublishedFilter(value);
              setCurrentPage(1);
            }}
          >
            <SelectTrigger className="w-[120px]">
              <SelectValue placeholder="发布状态" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">所有状态</SelectItem>
              <SelectItem value="true">已发布</SelectItem>
              <SelectItem value="false">未发布</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={chapterUploadFilter}
            onValueChange={(
              value:
                | "all"
                | "uploaded"
                | "notUploaded"
                | "audioEnabled"
                | "audioDisabled",
            ) => {
              setChapterUploadFilter(value);
              setCurrentPage(1);
            }}
          >
            <SelectTrigger className="w-[168px]">
              <SelectValue placeholder="章节上传状态" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部小说</SelectItem>
              <SelectItem value="uploaded">已上传章节</SelectItem>
              <SelectItem value="notUploaded">未上传章节</SelectItem>
              <SelectItem value="audioEnabled">已开启音频朗读</SelectItem>
              <SelectItem value="audioDisabled">未开启音频朗读</SelectItem>
            </SelectContent>
          </Select>
          <RefreshCcw
            size="16"
            className="cursor-pointer text-muted-foreground hover:text-primary transition-colors ml-2"
            onClick={handleRefresh}
          />
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={handleShowNovelStats}
            disabled={isStatsLoading}
          >
            <LineChart size="16" />
            {isStatsLoading ? "统计中..." : "统计小说数量"}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                disabled={syncMutation.isPending}
                className="flex items-center gap-2"
              >
                <RefreshCw
                  size="16"
                  className={syncMutation.isPending ? "animate-spin" : ""}
                />
                {syncMutation.isPending ? "同步中..." : "同步章节数"}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>确认同步小说章节数？</AlertDialogTitle>
                <AlertDialogDescription>
                  此操作会遍历数据库并重新统计所有小说的章节数。
                  <br />
                  <br />
                  <strong>注意：</strong>
                  该操作可能会消耗较多的数据库读写额度，请确认是否继续？
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction onClick={() => syncMutation.mutate()}>
                  确认同步
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <a href="/admin/novels/create">
            <Button>新建小说</Button>
          </a>
        </div>
      </div>

      <div className="relative rounded-md border">
        {isFetching && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/50 backdrop-blur-sm">
            <Spinner />
          </div>
        )}
        <Table style={{ minWidth: "800px" }}>
          <TableHeader>
            <TableRow>
              <TableHead
                className="cursor-pointer hover:bg-muted/50 w-[240px]"
                onClick={() => handleSort("title")}
              >
                <div className="flex items-center">
                  标题
                  {renderSortIcon("title")}
                </div>
              </TableHead>
              <TableHead className="w-[240px]">别名</TableHead>
              <TableHead className="w-[240px]">Slug</TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/50"
                onClick={() => handleSort("chapterCount")}
              >
                <div className="flex items-center">
                  章节数
                  {renderSortIcon("chapterCount")}
                </div>
              </TableHead>
              <TableHead>状态</TableHead>
              <TableHead>发布</TableHead>
              <TableHead>置顶</TableHead>
              <TableHead
                className="cursor-pointer hover:bg-muted/50"
                onClick={() => handleSort("createdAt")}
              >
                <div className="flex items-center">
                  创建时间
                  {renderSortIcon("createdAt")}
                </div>
              </TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {novels.length > 0 ? (
              novels.map((novel) => (
                <TableRow key={novel.id}>
                  <TableCell
                    className="font-medium max-w-[240px] whitespace-normal break-words"
                    title={novel.title}
                  >
                    <div className="flex items-start space-x-2">
                      {novel.isPinned && (
                        <Pin className="h-3 w-3 text-primary shrink-0 mt-1" />
                      )}
                      <a
                        href={`/novel/${novel.slug}`}
                        target="_blank"
                        className="hover:underline hover:text-primary"
                      >
                        <span className="whitespace-normal wrap-break-word">
                          {novel.title}
                        </span>
                      </a>
                    </div>
                  </TableCell>
                  <TableCell
                    className="max-w-[240px] whitespace-normal wrap-break-word"
                    title={novel.titleAlt}
                  >
                    {novel.titleAlt}
                  </TableCell>
                  <TableCell
                    className="text-muted-foreground max-w-[240px] whitespace-normal break-words"
                    title={novel.slug}
                  >
                    {novel.slug}
                  </TableCell>
                  <TableCell>{novel.chapterCount}</TableCell>
                  <TableCell>{novel.status}</TableCell>
                  <TableCell>
                    {novel.published ? (
                      <Check className="h-4 w-4 text-green-500" />
                    ) : (
                      <X className="h-4 w-4 text-muted-foreground" />
                    )}
                  </TableCell>
                  <TableCell>
                    {novel.isPinned ? (
                      <Check className="h-4 w-4 text-green-500" />
                    ) : (
                      <X className="h-4 w-4 text-muted-foreground" />
                    )}
                  </TableCell>
                  <TableCell>{formatDate(novel.createdAt)}</TableCell>
                  <TableCell className="text-right">
                    <NovelActions
                      novel={novel}
                      onDeleteClick={setDeletingNovel}
                    />
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={9}
                  className="h-24 text-center text-muted-foreground"
                >
                  未找到小说
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between px-2">
        <div className="text-sm text-muted-foreground">
          显示第 {(currentPage - 1) * pageSize + 1} 到{" "}
          {Math.min(currentPage * pageSize, total)} 条记录，共 {total} 条记录
        </div>
        <div className="flex items-center space-x-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={currentPage === 1}
          >
            上一页
          </Button>
          <div className="text-sm font-medium">
            第 {currentPage} 页 / 共 {totalPages} 页
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={currentPage >= totalPages || totalPages === 0}
          >
            下一页
          </Button>
          <Input
            type="number"
            min={1}
            max={Math.max(totalPages, 1)}
            value={jumpPage}
            onChange={(e) => setJumpPage(e.target.value)}
            placeholder="页码"
            className="h-8 w-20"
          />
          <Button variant="outline" size="sm" onClick={handlePageJump}>
            跳转
          </Button>
        </div>
      </div>

      <DeleteNovelDialog
        novel={deletingNovel}
        onOpenChange={(open) => !open && setDeletingNovel(null)}
      />

      <Dialog open={statsDialogOpen} onOpenChange={setStatsDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>小说统计信息</DialogTitle>
            <DialogDescription>
              基于当前全部小说数据的章节数量分布。
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 pt-2">
            <div className="rounded-lg border bg-muted/30 p-4">
              <p className="text-sm text-muted-foreground">全部小说数量</p>
              <p className="mt-1 text-2xl font-semibold">
                {statsData?.total ?? 0}
              </p>
            </div>
            <div className="rounded-lg border bg-muted/30 p-4">
              <p className="text-sm text-muted-foreground">
                ✅ 已上传章节的小说数量
              </p>
              <p className="mt-1 text-2xl font-semibold text-green-600">
                {statsData?.chapterCountNonZero ?? 0}
              </p>
            </div>
            <div className="rounded-lg border bg-muted/30 p-4">
              <p className="text-sm text-muted-foreground">
                ❌ 未上传章节的小说数量
              </p>
              <p className="mt-1 text-2xl font-semibold">
                {statsData?.chapterCountZero ?? 0}
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
