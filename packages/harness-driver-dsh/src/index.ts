import { AcpDriver, type AcpSessionInfo } from '@hh/harness-adapter/driver-acp';
import type { DshOptions } from '@hh/harness-driver-dsh/contract';
import { WorkspaceError } from '@hh/harness-adapter/driver';
import { readDshTranscript } from './history-transcript.js';
import { dshHome, dshHistorySummaries } from './history-summaries.js';

export type { DshOptions } from '@hh/harness-driver-dsh/contract';

export class DshDriver extends AcpDriver {
  constructor(options: DshOptions) {
    super('dsh', options, 'deepseek-harness-acp', ['--profile', 'acp']);
  }

  async readHistoryReference(nativeId: string) {
    let cursor: string | undefined;
    const visited = new Set<string>();
    do {
      const page = await this.historyPage(
        { allProjects: true, ...(cursor ? { cursor } : {}) },
        nativeId,
      );
      const [session] = page.items;
      if (session?.cwd) {
        return {
          id: nativeId,
          title: session.title,
          cwd: session.cwd,
          ...(session.updatedAt !== undefined
            ? { updatedAt: new Date(session.updatedAt).toISOString() }
            : {}),
          messages: await readDshTranscript(dshHome(this.options), nativeId, session.cwd),
        };
      }
      cursor = page.nextCursor;
      if (cursor && visited.has(cursor)) throw new Error('ACP history cursor did not advance');
      if (cursor) visited.add(cursor);
    } while (cursor);
    throw new WorkspaceError('unavailable', 'DSH session is unavailable');
  }

  protected override historySummaries(sessions: AcpSessionInfo[]) {
    return dshHistorySummaries(sessions, this.options);
  }
}
