import { consoleImageProxyUrl } from '../pages/project-item-detail/adapter/presentation/ProjectItemMediaSource';
import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerProjectItemDetailGateway } from './adapter-interface/serverProjectItemDetailGateway';

const markdownImagePattern = /!\[[^\]]*\]\(([^)]+)\)/g;
const githubContentHostPattern =
  /^[a-z0-9][a-z0-9.-]*\.githubusercontent\.com$/;
const legacyGithubAssetPath =
  /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/assets\/[0-9]+\/[A-Za-z0-9_-]+$/;
export const IMAGE_REQUEST_TIMEOUT_MILLISECONDS = 5000;
const applicationOrigin = globalThis.location?.origin ?? 'http://localhost';

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)),
    );
  return btoa(binary);
};

const isGitHubImageUrl = (value: string): boolean => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '') return false;
  if (url.hostname === 'github.com')
    return (
      url.pathname.startsWith('/user-attachments/') ||
      legacyGithubAssetPath.test(url.pathname)
    );
  return githubContentHostPattern.test(url.hostname);
};

const cacheBodyImages = async (
  body: string,
  fetchRequest: typeof fetch,
  itemUrl: string | undefined,
): Promise<string> => {
  const imageUrls = Array.from(body.matchAll(markdownImagePattern))
    .map((match) => match[1]?.trim())
    .filter((url): url is string => {
      if (url?.startsWith('/') === true) {
        if (url.startsWith('//')) return false;
        return new URL(url, applicationOrigin).origin === applicationOrigin;
      }
      return itemUrl !== undefined && isGitHubImageUrl(url);
    });
  let cachedBody = body;
  const cachedImages = await Promise.all(
    imageUrls.map(async (imageUrl) => {
      try {
        const abortController = new AbortController();
        const timeout = setTimeout(
          () => abortController.abort(),
          IMAGE_REQUEST_TIMEOUT_MILLISECONDS,
        );
        let dataUrl: string;
        try {
          const requestUrl =
            itemUrl === undefined || !isGitHubImageUrl(imageUrl)
              ? imageUrl
              : consoleImageProxyUrl(imageUrl, itemUrl);
          const response = await fetchRequest(requestUrl, {
            credentials: 'same-origin',
            signal: abortController.signal,
          });
          if (!response.ok)
            throw new Error(`Image response status ${response.status}`);
          const contentType =
            response.headers.get('content-type') ?? 'application/octet-stream';
          dataUrl = `data:${contentType};base64,${bytesToBase64(new Uint8Array(await response.arrayBuffer()))}`;
        } finally {
          clearTimeout(timeout);
        }
        return { imageUrl, dataUrl };
      } catch (error) {
        console.error(`Unable to cache project item image ${imageUrl}`, error);
        return { imageUrl, dataUrl: undefined };
      }
    }),
  );
  for (const { imageUrl, dataUrl } of cachedImages)
    if (dataUrl)
      cachedBody = cachedBody.replaceAll(`](${imageUrl})`, `](${dataUrl})`);
  return cachedBody;
};

export const projectItemDetailSync =
  (
    gateway: ServerProjectItemDetailGateway,
    localStore: LocalStoreRepositories,
    fetchRequest: typeof fetch = globalThis.fetch,
  ) =>
  async (pjcode: string, projectItemId: string) => {
    const result = await gateway.readProjectItemDetail(pjcode, projectItemId);
    if (result.kind === 'found') {
      await localStore.projectItemDetailRepository.save({
        ...result.detail,
        body: await cacheBodyImages(
          result.detail.body,
          fetchRequest,
          result.detail.url,
        ),
      });
      await localStore.commentRepository.replaceForProjectItem(
        projectItemId,
        await Promise.all(
          result.comments.map(async (comment) => ({
            ...comment,
            body: await cacheBodyImages(
              comment.body,
              fetchRequest,
              result.detail.url,
            ),
          })),
        ),
      );
    }
    if (result.kind === 'notFound') {
      await localStore.projectItemDetailRepository.delete(projectItemId);
      await localStore.commentRepository.replaceForProjectItem(
        projectItemId,
        [],
      );
    }
    return result.kind;
  };
