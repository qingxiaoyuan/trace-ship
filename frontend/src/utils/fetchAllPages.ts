import type { PaginatedData } from '@/types';

/** 拉取分页接口的全部数据；分页大小以服务端实际返回值为准。 */
export async function fetchAllPages<T>(
  fetchPage: (page: number, pageSize: number) => Promise<PaginatedData<T>>,
  pageSize = 100,
): Promise<PaginatedData<T>> {
  const first = await fetchPage(1, pageSize);
  const effectivePageSize = first.page_size > 0 ? first.page_size : pageSize;
  const pageCount = Math.ceil(first.total / effectivePageSize);

  if (pageCount <= 1) return first;

  const rest = await Promise.all(
    Array.from({ length: pageCount - 1 }, (_, index) => fetchPage(index + 2, pageSize)),
  );

  return {
    ...first,
    results: [first, ...rest].flatMap((page) => page.results),
  };
}
