// @ts-check
/** What every view gets: API access, live events that end with the view, error reporting and self-refreshing sections. */
import { errorText, isAbort } from './api.js';
import { replace } from './dom.js';
import { errorPanel } from './components/ui.js';

/**
 * @typedef {import('./dom.js').Child} Child
 * @typedef {object} Shell
 * @property {import('./api.js').Api} api
 * @property {import('./stream.js').Stream} stream
 * @property {(message: string, tone?: 'ok' | 'info' | 'bad') => void} toast
 * @property {(hash: string) => void} navigate
 * @property {() => any} status the latest answer of GET /api/status, or null
 * @property {() => Promise<any>} refreshStatus
 * @property {(listener: (status: any) => void) => () => void} onStatus called on every change
 * @property {(title: string) => void} setTitle
 * @property {() => void} skipSetup do not open the setup page by itself again in this browser session
 */

/**
 * @template T
 * @typedef {object} LiveOptions
 * @property {(signal: AbortSignal) => Promise<T>} load
 * @property {(data: T) => Child} [render] draws the whole content again, only when the data changed
 * @property {(data: T) => void} [update] instead of `render`: the view changes its own elements
 * @property {Child} [skeleton]
 * @property {string[]} [topics] stream topics that make it load again
 * @property {(payload: any) => boolean} [when] which events matter
 */

const REFRESH_DELAY_MS = 250;

/** @param {Shell} shell @param {{ root: HTMLElement, params: Record<string, string>, query: Record<string, string> }} view */
export function createContext(shell, { root, params, query }) {
  const controller = new AbortController();
  /** @type {Array<() => void>} */
  const cleanups = [];

  const ctx = {
    ...shell,
    root,
    params,
    query,
    signal: controller.signal,

    /** @param {string} topic @param {(payload: any) => void} listener */
    on(topic, listener) {
      cleanups.push(shell.stream.on(topic, listener));
    },
    /** @param {(status: any) => void} listener */
    watchStatus(listener) {
      cleanups.push(shell.onStatus(listener));
    },
    /** @param {() => void} fn */
    onLeave(fn) {
      cleanups.push(fn);
    },
    /** @param {unknown} err */
    report(err) {
      if (!isAbort(err) && /** @type {any} */ (err)?.status !== 401) shell.toast(errorText(err), 'bad');
    },
    /**
     * Run something a person started; failures are shown, never swallowed.
     * @template T @param {() => Promise<T>} work @returns {Promise<T | undefined>} undefined when it failed
     */
    async attempt(work) {
      try {
        return await work();
      } catch (err) {
        ctx.report(err);
        return undefined;
      }
    },
    /**
     * A part of the page that loads its data, shows a skeleton meanwhile, and refreshes itself on events.
     * @template T @param {HTMLElement} container @param {LiveOptions<T>} options
     * @returns {{ refresh: () => Promise<void> }}
     */
    live(container, options) {
      let shown = '';
      let loaded = false;
      let running = false;
      let again = false;
      let timer = 0;
      if (options.skeleton) replace(container, options.skeleton);

      async function refresh() {
        if (running) {
          again = true;
          return;
        }
        running = true;
        try {
          do {
            again = false;
            const data = await options.load(controller.signal);
            if (controller.signal.aborted) return;
            const signature = JSON.stringify(data);
            if (loaded && signature === shown) continue;
            if (options.render) replace(container, options.render(data));
            else {
              if (!loaded) container.replaceChildren();
              options.update?.(data);
            }
            loaded = true;
            shown = signature;
          } while (again);
        } catch (err) {
          if (controller.signal.aborted || isAbort(err)) return;
          // Old data with a message is more useful than no data.
          if (loaded) ctx.report(err);
          else replace(container, errorPanel(err, refresh));
        } finally {
          running = false;
        }
      }
      const soon = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, REFRESH_DELAY_MS);
      };
      for (const topic of options.topics ?? []) {
        ctx.on(topic, (payload) => {
          if (!options.when || options.when(payload)) soon();
        });
      }
      ctx.on('reconnected', soon);
      cleanups.push(() => window.clearTimeout(timer));
      refresh();
      return { refresh };
    },
  };

  return {
    ctx,
    dispose() {
      controller.abort();
      for (const fn of cleanups.splice(0)) fn();
    },
  };
}

/** @typedef {ReturnType<typeof createContext>['ctx']} Ctx */
