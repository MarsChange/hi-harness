import { isDesktop, prepareSteps, registryPointer, type Observation } from './actions.js';
import type { Driver } from './driver.js';
import { positive, object, type Peer } from './stdio.js';
import { recognize } from './vision.js';

export type VisualAccess = {
  inference?: import('@hi-harness/plugin-sdk').VisualInference | undefined;
  shareImages?: boolean;
  drive?: boolean;
  attachImage?: ((url: string) => void) | undefined;
};

// Only the opted-in desktop tool can see this inventory. An inventory
// never grants control of any of the listed processes.
export async function listInventory(
  driver: Driver,
  local: Peer,
  action: 'list_apps' | 'list_windows',
  app?: string,
) {
  const state = app
    ? await local.request('resolveApp', {
        app,
        activate: false,
        inventory: true,
        ...(action === 'list_apps' && { lookupInstalled: true }),
      })
    : undefined;
  if (state?.error) throw Error('denied');
  // The registry's app name can differ from the user's localized name.
  if (action === 'list_apps')
    return driver.listApps(app, typeof state?.bundle === 'string' ? state.bundle : undefined);
  const pids = state?.pids;
  if (Array.isArray(pids) && pids.length > 1) throw Error('ambiguous_app');
  const rows =
    app && Array.isArray(pids) && pids.length === 1 && typeof state?.bundle === 'string'
      ? (await driver.applicationWindows(positive(pids[0]), state.bundle, app)).map(
          ({ app, title, window, focused, main, minimized, geometry }) => ({
            app,
            title,
            window,
            focused,
            main,
            minimized,
            ready: !!geometry && !state.hidden,
          }),
        )
      : (await driver.windows())
          .filter((w) => !app || (Array.isArray(pids) && pids.includes(w.pid)))
          .map(({ app, title, window }) => ({ app, title, window }));
  return {
    status: 'listed',
    untrusted: true,
    ...(app
      ? {
          running: Array.isArray(pids) && pids.length > 0,
          hidden: state?.hidden === true,
          active: state?.active === true,
        }
      : {}),
    windows: rows.slice(0, 48),
    truncated: rows.length > 48,
  };
}

export async function readDisplay(
  driver: Driver,
  local: Peer,
  id: number | undefined,
  check: () => void,
  attach?: (url: string) => void,
) {
  const shot = await driver.surface('display', { displayId: id });
  check();
  if (typeof shot.error === 'string') throw Error(shot.error);
  const capturedAt = Date.now();
  const displayId = positive(shot.displayId);
  const width = positive(shot.width),
    height = positive(shot.height);
  const displayWidth = positive(shot.displayWidth),
    displayHeight = positive(shot.displayHeight);
  if (
    (id && id !== displayId) ||
    !Array.isArray(shot.displays) ||
    typeof shot.primary !== 'boolean' ||
    typeof shot.image !== 'string' ||
    shot.image.length > 4194304 ||
    !shot.image.startsWith('data:image/jpeg;base64,/9j/') ||
    Math.max(width, height) > 1600
  )
    throw Error('image');
  const displays = shot.displays.slice(0, 32).map((item) => {
    const d = object(item);
    if (
      typeof d.x !== 'number' ||
      typeof d.y !== 'number' ||
      !Number.isSafeInteger(d.x) ||
      !Number.isSafeInteger(d.y)
    )
      throw Error('image');
    return {
      id: positive(d.id),
      width: positive(d.width),
      height: positive(d.height),
      x: d.x,
      y: d.y,
    };
  });
  if (
    !displays.some(
      (d) => d.id === displayId && d.width === displayWidth && d.height === displayHeight,
    )
  )
    throw Error('display_unavailable');
  const ocr = await recognize(local, { width, height, image: shot.image }, {});
  check();
  const verified = await local.request('validate');
  check();
  if (
    (verified.primary === displayId) !== shot.primary ||
    (shot.primary && (verified.width !== displayWidth || verified.height !== displayHeight))
  )
    throw Error('stale_view');
  attach?.(shot.image);
  return {
    displayId,
    primary: shot.primary,
    displays,
    capturedAt,
    imageAttached: !!attach,
    untrusted: true,
    width,
    height,
    displayWidth,
    displayHeight,
    truncated: ocr.truncated,
    lines: ocr.lines.map((line) =>
      shot.primary
        ? {
            ...line,
            point: {
              x: Math.floor((line.x + line.width / 2) * displayWidth),
              y: Math.floor((line.y + line.height / 2) * displayHeight),
            },
          }
        : line,
    ),
    help: shot.primary
      ? 'Desktop gestures use scope desktop and displayWidth × displayHeight points, not image pixels. Prefer open_app or focus_window for app tasks.'
      : 'Read-only display. Use focus_window on a named application for input.',
  };
}

export async function reviewDesktopGesture(
  local: Peer,
  displayId: number,
  previous: Observation & { expires: number },
  steps: Parameters<typeof prepareSteps>[0],
  check: () => void,
) {
  const dimensions = previous.desktopFrame;
  if (!dimensions || previous.expires <= Date.now()) throw Error('stale_view');
  const plan = prepareSteps(steps, previous);
  const action = plan?.actions.length === 1 ? plan.actions[0] : undefined;
  const gesture = action && isDesktop(action) ? registryPointer(action) : undefined;
  if (!plan || !gesture) throw Error('stale_view');
  const approval = await local.request(
    'confirmAction',
    { action: gesture.action, steps: plan.review },
    90000,
  );
  check();
  if (approval.approved !== true) throw Error('cancelled');
  const validate = async () => {
    check();
    const now = await local.request('validate');
    check();
    if (
      now.writable !== true ||
      now.width !== dimensions.width ||
      now.height !== dimensions.height ||
      now.primary !== displayId ||
      previous.expires <= Date.now()
    )
      throw Error('stale_view');
  };
  await validate();
  return { gesture, dimensions, validate };
}
