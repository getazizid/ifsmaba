(() => {
  const endpoint = document.querySelector('main[data-live-endpoint]')?.dataset.liveEndpoint;
  if (!endpoint) return;

  const selector = '[data-live-region]';
  function markupOf(node) {
    if (!node.querySelector('[data-portal-flash]')) return node.outerHTML;
    const copy = node.cloneNode(true);
    for (const flash of copy.querySelectorAll('[data-portal-flash]')) flash.remove();
    return copy.outerHTML;
  }
  const regions = new Map(Array.from(document.querySelectorAll(selector), node => [
    node.dataset.liveRegion, { node, markup: markupOf(node), next: null }
  ]));
  let timer;
  let fetching = false;
  let queued = false;

  function applyUpdates() {
    if (document.hidden || document.querySelector('dialog[open]')) return;
    for (const region of regions.values()) {
      if (!region.next) continue;
      const { node } = region;
      const focused = node.contains(document.activeElement) ? document.activeElement : null;
      const filter = focused?.dataset.assignmentFilter;
      const link = focused?.closest('a[href]');
      const buttonId = focused?.matches('button[id]') ? focused.id : '';
      if ((focused && !filter && !link && !buttonId) || node.querySelector('details.upload[open], details.withdrawal[open], .is-loading') ||
          Array.from(node.querySelectorAll('input[type="file"]')).some(input => input.files?.length)) continue;

      const replacement = document.importNode(region.next, true);
      region.markup = markupOf(region.next);
      region.next = null;
      for (const dialog of replacement.querySelectorAll('dialog[open]')) dialog.removeAttribute('open');
      const activeFilter = node.querySelector('[data-assignment-filter][aria-pressed="true"]')?.dataset.assignmentFilter;
      if (activeFilter) {
        for (const tab of replacement.querySelectorAll('[data-assignment-filter]')) {
          tab.setAttribute('aria-pressed', String(tab.dataset.assignmentFilter === activeFilter));
        }
      }
      const gradeDetails = node.querySelector('.grade-breakdown');
      const newGradeDetails = replacement.querySelector('.grade-breakdown');
      if (gradeDetails && newGradeDetails) newGradeDetails.open = gradeDetails.open;
      const flash = node.querySelector(':scope > [data-portal-flash]');
      if (flash) replacement.firstElementChild?.after(flash);
      const scroll = Array.from(node.querySelectorAll('.table-wrap'), table => table.scrollLeft);
      node.replaceWith(replacement);
      region.node = replacement;
      replacement.dispatchEvent(new Event('portal:updated', { bubbles: true }));
      replacement.querySelectorAll('.table-wrap').forEach((table, index) => { table.scrollLeft = scroll[index] || 0; });
      if (filter) {
        Array.from(replacement.querySelectorAll('[data-assignment-filter]'))
          .find(button => button.dataset.assignmentFilter === filter)?.focus({ preventScroll: true });
      } else if (link) {
        Array.from(replacement.querySelectorAll('a[href]')).find(anchor => anchor.href === link.href)?.focus({ preventScroll: true });
      } else if (buttonId) {
        document.getElementById(buttonId)?.focus({ preventScroll: true });
      }
    }
  }

  async function refresh() {
    if (document.hidden) return;
    if (fetching) {
      queued = true;
      return;
    }
    fetching = true;
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(location.href, {
        cache: 'no-store',
        redirect: 'manual',
        headers: { 'X-Portal-Live': '1' },
        signal: controller.signal
      });
      if (!response.ok) return;
      const updated = new DOMParser().parseFromString(await response.text(), 'text/html');
      for (const next of updated.querySelectorAll(selector)) {
        const region = regions.get(next.dataset.liveRegion);
        if (region) region.next = markupOf(next) === region.markup ? null : next;
      }
      applyUpdates();
    } catch {
      // The next notification or periodic check retries the refresh.
    } finally {
      clearTimeout(abort);
      fetching = false;
      if (queued) {
        queued = false;
        schedule();
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 250);
  }

  let source;
  function connect() {
    if (document.hidden || source || !('EventSource' in window)) return;
    source = new EventSource(endpoint);
    source.addEventListener('open', schedule);
    source.addEventListener('change', schedule);
  }
  function disconnect() {
    source?.close();
    source = null;
  }
  connect();
  setInterval(() => {
    if (!document.hidden) schedule();
  }, 30_000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) disconnect();
    else {
      connect();
      schedule();
    }
  });
  window.addEventListener('pagehide', disconnect);
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      connect();
      schedule();
    }
  });
  for (const event of ['change', 'toggle', 'close', 'focusout']) {
    document.addEventListener(event, () => setTimeout(applyUpdates, 0), true);
  }
})();
