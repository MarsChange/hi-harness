import { posix, win32 } from 'node:path';
import { ApplicationError, type SessionReferenceProvider } from '@hi-harness/contracts';
import { WorkspaceError, type Harness } from '@hi-harness/harness-adapter';

const defaultMaxSearchPages = 5;

export function dshReferences(
  profileId: string,
  resource: () => Promise<Harness>,
  options?: { maxSearchPages?: number },
): SessionReferenceProvider {
  return acpReferences(
    {
      id: 'dsh:' + profileId,
      profileId,
      label: 'DeepSeek Harness',
      iconUrl: '/source-deepseek.svg',
      searchable: true,
    },
    resource,
    options,
  );
}

export function acpReferences(
  source: import('@hi-harness/contracts').SessionReferenceSource,
  resource: () => Promise<Harness>,
  options?: { maxSearchPages?: number },
): SessionReferenceProvider {
  const maxPages = options?.maxSearchPages ?? defaultMaxSearchPages;
  return {
    ...source,
    async list(query, cursor, listOptions) {
      listOptions?.signal?.throwIfAborted();
      const harness = await resource();
      const visited = new Set<string>();
      let pages = 0;
      do {
        listOptions?.signal?.throwIfAborted();
        if (cursor) visited.add(cursor);
        const page = await harness.searchHistory({
          allProjects: true,
          query,
          ...(cursor ? { cursor } : {}),
        });
        pages += 1;
        cursor = page.nextCursor;
        if (cursor && visited.has(cursor)) throw new Error('ACP history cursor did not advance');
        const items = page.items.map(({ nativeSessionId, title, cwd, updatedAt }) => ({
          id: nativeSessionId,
          title,
          ...(cwd
            ? {
                project: {
                  id: cwd,
                  name: (posix.isAbsolute(cwd) ? posix : win32).basename(cwd) || cwd,
                },
              }
            : {}),
          ...(updatedAt === undefined ? {} : { updatedAt: new Date(updatedAt).toISOString() }),
        }));
        if (items.length || !query || pages >= maxPages) {
          return { items, ...(cursor ? { nextCursor: cursor } : {}) };
        }
      } while (cursor);
      return { items: [] };
    },
    async read({ id, url }) {
      if (!id || url) throw new ApplicationError('invalid_request', 'Expected a native session ID');
      try {
        const reference = await (await resource()).readReference(id);
        return {
          id: reference.id,
          title: reference.title,
          content: reference.content,
          ...(reference.updatedAt ? { updatedAt: reference.updatedAt } : {}),
        };
      } catch (error) {
        if (error instanceof WorkspaceError && error.code === 'unavailable')
          throw new ApplicationError('not_found', 'Native transcript is unavailable');
        if (error instanceof WorkspaceError && error.code === 'rejected')
          throw new ApplicationError('invalid_request', error.message);
        if (error instanceof WorkspaceError && ['unknown', 'unsupported'].includes(error.code))
          throw new ApplicationError('unavailable', error.message);
        throw error;
      }
    },
  };
}
