import type { EmailProvider } from "@/utils/email/types";
import type { ParsedMessage } from "@/utils/types";

// Outlook returns at most 20 messages per request, and its next-page token
// resumes after a whole page, so every search request asks for one page of 20.
export const SEARCH_PAGE_SIZE = 20;
// A result is about 650 characters (an estimated 8-11K tokens for 50 of them),
// so the default stays well inside a local model's context; 100 is the ceiling.
export const SEARCH_INBOX_DEFAULT_RESULTS = 40;
export const SEARCH_INBOX_MAX_RESULTS = 100;
// Outlook filters some of a page out after fetching it, so a page can come back
// thin; this stops a run of thin pages from turning into dozens of requests.
const SEARCH_INBOX_MAX_PAGES = 10;
// Pages are by position, so mail changed between pages makes the next page skip
// mail; the hint says so where the model is about to act on the results.
export const NEXT_PAGE_HINT =
  "More results exist. Call search_inbox again with the same query, folderId, account and maxResults, and pageToken set to nextPageToken. Page through everything before archiving, moving or marking results, since that shifts the pages; or act first and then search again without pageToken.";

// A provider's next-page token resumes after a whole page, so a page cannot be
// cut short without skipping mail: pages are fetched whole, and another only
// while it still fits under the limit.
export async function searchPages(
  emailProvider: EmailProvider,
  {
    query,
    folderId,
    limit,
    pageToken,
  }: { query: string; folderId?: string; limit: number; pageToken?: string },
) {
  // An Outlook next-page token keeps the size of the first request.
  const pageSize = Math.min(limit, SEARCH_PAGE_SIZE);
  const messages: ParsedMessage[] = [];
  let nextPageToken = pageToken;
  for (let page = 0; page < SEARCH_INBOX_MAX_PAGES; page++) {
    const result = await emailProvider.searchMessages({
      query,
      folderId,
      maxResults: pageSize,
      pageToken: nextPageToken,
    });
    messages.push(...result.messages);
    nextPageToken = result.nextPageToken;
    if (!nextPageToken || messages.length + pageSize > limit) break;
  }
  return { messages, nextPageToken };
}
