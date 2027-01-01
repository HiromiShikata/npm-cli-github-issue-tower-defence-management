import type { LocalStoreRepositories } from './adapter-interface/localStoreRepositories';
import type { ServerProjectItemDetailGateway } from './adapter-interface/serverProjectItemDetailGateway';

const markdownImagePattern = /!\[[^\]]*\]\(([^)]+)\)/g;

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)),
    );
  return btoa(binary);
};

const cacheBodyImages = async (
  body: string,
  fetchRequest: typeof fetch,
): Promise<string> => {
  const imageUrls = Array.from(body.matchAll(markdownImagePattern))
    .map((match) => match[1]?.trim())
    .filter((url): url is string => url?.startsWith('/'));
  let cachedBody = body;
  for (const imageUrl of imageUrls) {
    try {
      const response = await fetchRequest(imageUrl, {
        credentials: 'same-origin',
      });
      if (!response.ok)
        throw new Error(`Image response status ${response.status}`);
      const contentType =
        response.headers.get('content-type') ?? 'application/octet-stream';
      const dataUrl = `data:${contentType};base64,${bytesToBase64(new Uint8Array(await response.arrayBuffer()))}`;
      cachedBody = cachedBody.replaceAll(`](${imageUrl})`, `](${dataUrl})`);
    } catch (error) {
      console.error(`Unable to cache project item image ${imageUrl}`, error);
    }
  }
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
        body: await cacheBodyImages(result.detail.body, fetchRequest),
      });
      await localStore.commentRepository.replaceForProjectItem(
        projectItemId,
        result.comments,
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
