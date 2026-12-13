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
  let filterVersion = 0;
  let filterQueue = Promise.resolve();
  let pendingFilter = null;
  let filterUpdate = false;

  function applyUpdates() {
    if (pendingFilter || document.hidden || document.querySelector('dialog[open]')) return;
    for (const region of regions.values()) {
      if (!region.next) continue;
      const { node } = region;
      const focused = node.contains(document.activeElement) ? document.activeElement : null;
      const filter = focused?.dataset.assignmentFilter;
      const link = focused?.closest('a[href]');
      const tableSort = link?.dataset.tableSort;
      const tableTrigger = focused?.matches('[data-open-table-options]');
      const buttonId = focused?.matches('button[id]') ? focused.id : '';
      const filterField = filterUpdate && focused?.form?.matches('[data-live-filter]') ? focused.name : '';
      if ((focused && !filter && !link && !buttonId && !filterField && !tableTrigger) || node.querySelector('details.upload[open], details.withdrawal[open], .is-loading') ||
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
      if (flash && !replacement.querySelector(':scope > [data-portal-flash]')) replacement.firstElementChild?.after(flash);
      const scroll = Array.from(node.querySelectorAll('.table-wrap'), table => table.scrollLeft);
      node.replaceWith(replacement);
      region.node = replacement;
      replacement.dispatchEvent(new Event('portal:updated', { bubbles: true }));
      replacement.querySelectorAll('.table-wrap').forEach((table, index) => { table.scrollLeft = scroll[index] || 0; });
      if (filter) {
        Array.from(replacement.querySelectorAll('[data-assignment-filter]'))
          .find(button => button.dataset.assignmentFilter === filter)?.focus({ preventScroll: true });
      } else if (tableSort) {
        Array.from(replacement.querySelectorAll('[data-table-sort]'))
          .find(anchor => anchor.dataset.tableSort === tableSort)?.focus({ preventScroll: true });
      } else if (tableTrigger) {
        Array.from(replacement.querySelectorAll('[data-open-table-options]'))
          .find(trigger => trigger.offsetWidth)?.focus({ preventScroll: true });
      } else if (link) {
        Array.from(replacement.querySelectorAll('a[href]')).find(anchor => anchor.href === link.href)?.focus({ preventScroll: true });
      } else if (buttonId) {
        document.getElementById(buttonId)?.focus({ preventScroll: true });
      } else if (filterField) {
        Array.from(replacement.querySelectorAll('[data-live-filter] [name]'))
          .find(field => field.name === filterField && field.type !== 'hidden')?.focus({ preventScroll: true });
      }
    }
    if ([...regions.values()].every(region => !region.next)) filterUpdate = false;
  }

  async function readRegions(response) {
    const updated = new DOMParser().parseFromString(await response.text(), 'text/html');
    return [...updated.querySelectorAll(selector)].filter(next => regions.has(next.dataset.liveRegion));
  }

  function queueUpdates(updates) {
    for (const next of updates) {
      const region = regions.get(next.dataset.liveRegion);
      region.next = markupOf(next) === region.markup && !filterUpdate ? null : next;
    }
    applyUpdates();
  }

  function changeFilters(url, push) {
    const version = ++filterVersion;
    const previous = new URL(location.href);
    const appliedClass = document.querySelector('[data-auto-filter][name="kelas"] option[selected]');
    if (!previous.searchParams.has('kelas') && appliedClass) previous.searchParams.set('kelas', appliedClass.value);
    pendingFilter = url;
    filterQueue = filterQueue.then(async () => {
      if (version !== filterVersion) return;
      try {
        const response = await fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        const updates = response.ok ? await readRegions(response) : [];
        if (version !== filterVersion) return;
        if (!updates.length) throw new Error('Filter page unavailable');
        if (push && url.href !== location.href) {
          history.replaceState(history.state, '', previous);
          history.pushState(null, '', url);
        }
        pendingFilter = null;
        filterUpdate = true;
        queueUpdates(updates);
      } catch {
        if (version !== filterVersion) return;
        pendingFilter = null;
        if (url.href === location.href) location.reload();
        else location.assign(url);
      }
    });
  }

  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-open-table-options], [data-close-table-options]');
    if (trigger) {
      const dialog = document.querySelector('[data-table-options-dialog]');
      if (trigger.hasAttribute('data-close-table-options')) dialog?.close();
      else if (dialog && !dialog.open) {
        dialog.showModal();
        dialog.addEventListener('close', () => trigger.focus({ preventScroll: true }), { once: true });
      }
      return;
    }
    const link = event.target.closest('a[data-live-table-link]');
    if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname) return;
    event.preventDefault();
    link.closest('[data-table-options-dialog]')?.close();
    changeFilters(url, true);
  });
  document.addEventListener('change', event => {
    const select = event.target;
    if (select.matches('select[data-auto-filter]')) select.form?.requestSubmit();
    if (select.matches('select[data-table-filter-column]') && select.form.elements.isi.value.trim()) {
      select.form.requestSubmit();
    }
  });
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!form.matches('[data-live-filter]')) return;
    const url = new URL(form.action);
    if (url.origin !== location.origin || url.pathname !== location.pathname) return;
    event.preventDefault();
    form.closest('[data-table-options-dialog]')?.close();
    const params = new URLSearchParams(new FormData(form));
    if (pendingFilter?.pathname === url.pathname && params.has('kelas')) {
      if (form.classList.contains('scope-bar')) {
        url.search = pendingFilter.search;
        url.searchParams.set('kelas', params.get('kelas'));
        url.searchParams.delete('page');
      } else {
        params.set('kelas', pendingFilter.searchParams.get('kelas') ?? params.get('kelas'));
        url.search = params.toString();
      }
    } else {
      url.search = params.toString();
    }
    changeFilters(url, true);
  });
  window.addEventListener('popstate', () => {
    if (filterVersion) changeFilters(new URL(location.href), false);
  });

  async function refresh() {
    if (document.hidden || pendingFilter) return;
    if (fetching) {
      queued = true;
      return;
    }
    fetching = true;
    const version = filterVersion;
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
      const updates = await readRegions(response);
      if (version === filterVersion && !pendingFilter) queueUpdates(updates);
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
