const confirmDialog = document.getElementById('confirm-delete');

function show(dialog, trigger) {
  if (!dialog || dialog.open) return;
  dialog.showModal();
  if (trigger) dialog.addEventListener('close', () => trigger.focus(), { once: true });
}

for (const dialog of document.querySelectorAll('dialog[data-auto-open]')) {
  dialog.removeAttribute('open');
  show(dialog);
}

const adminDrawer = document.getElementById('admin-drawer');
const adminMenuToggle = document.querySelector('[data-admin-menu-toggle]');
const adminSidebar = document.querySelector('[data-admin-sidebar]');
const mobileMenu = window.matchMedia('(max-width: 54rem)');

if (adminSidebar && document.querySelector('[data-desktop-menu-toggle]')) {
  const preference = 'ifsmaba:admin:sidebar-collapsed';
  let collapsed = false;
  try {
    collapsed = localStorage.getItem(preference) === 'true';
  } catch {
    // The toggle still works when storage is unavailable.
  }

  function syncDesktopMenu() {
    const hidden = collapsed && !mobileMenu.matches;
    document.body.classList.toggle('admin-sidebar-collapsed', hidden);
    const toggle = document.querySelector('[data-desktop-menu-toggle]');
    if (!toggle) return;
    const label = hidden ? 'Tampilkan sidebar' : 'Sembunyikan sidebar';
    toggle.setAttribute('aria-expanded', String(!hidden));
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }

  document.body.classList.add('has-desktop-menu');
  syncDesktopMenu();
  mobileMenu.addEventListener('change', syncDesktopMenu);
  document.addEventListener('portal:updated', syncDesktopMenu);
  document.addEventListener('click', event => {
    if (mobileMenu.matches || !event.target.closest('[data-desktop-menu-toggle]')) return;
    collapsed = !collapsed;
    try {
      localStorage.setItem(preference, String(collapsed));
    } catch {
      // Keep the current tab's preference for as long as it is open.
    }
    syncDesktopMenu();
  });
}

if (adminDrawer?.showModal && adminMenuToggle && adminSidebar) {
  document.body.classList.add('has-admin-drawer');

  adminMenuToggle.addEventListener('click', () => {
    if (!mobileMenu.matches || adminDrawer.open) return;
    adminDrawer.append(adminSidebar);
    adminDrawer.showModal();
    adminMenuToggle.setAttribute('aria-expanded', 'true');
    document.body.classList.add('admin-menu-open');
  });
  adminDrawer.addEventListener('close', () => {
    adminDrawer.before(adminSidebar);
    adminMenuToggle.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('admin-menu-open');
    if (mobileMenu.matches) adminMenuToggle.focus();
  });
  mobileMenu.addEventListener('change', () => {
    if (!mobileMenu.matches && adminDrawer.open) adminDrawer.close();
  });
  adminDrawer.addEventListener('click', event => {
    if (event.target !== adminDrawer) return;
    const bounds = adminDrawer.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX >= bounds.right ||
        event.clientY < bounds.top || event.clientY >= bounds.bottom) adminDrawer.close();
  });

  let swipeStart;
  adminDrawer.addEventListener('touchstart', event => {
    swipeStart = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  adminDrawer.addEventListener('touchcancel', () => { swipeStart = null; });
  adminDrawer.addEventListener('touchend', event => {
    const end = event.changedTouches[0];
    const start = swipeStart;
    swipeStart = null;
    if (start && end?.identifier === start.identifier &&
        start.clientX - end.clientX >= 64 && Math.abs(start.clientY - end.clientY) < 36) {
      adminDrawer.close();
    }
  }, { passive: true });
}

document.addEventListener('click', async event => {
  const trigger = event.target.closest('[data-copy-missing]');
  if (!trigger) return;
  const status = document.getElementById('copy-missing-status');
  const dialog = document.getElementById('copy-missing-dialog');
  trigger.disabled = true;
  trigger.classList.add('is-loading');
  status.textContent = 'Mengambil daftar…';
  try {
    const response = await fetch(trigger.dataset.copyMissing, {
      headers: { 'X-Portal-Live': '1' },
      redirect: 'error'
    });
    if (!response.ok) throw new Error('Gagal mengambil daftar');
    const list = await response.text();
    try {
      await navigator.clipboard.writeText(list);
      status.textContent = 'Disalin.';
    } catch {
      status.textContent = '';
      const text = dialog.querySelector('textarea');
      text.value = list;
      show(dialog, trigger);
      text.focus();
      text.select();
    }
  } catch {
    status.textContent = 'Daftar gagal dimuat. Coba lagi.';
  } finally {
    trigger.disabled = false;
    trigger.classList.remove('is-loading');
  }
});

document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-open-dialog], [data-close-dialog], [data-delete-action], [data-password-modal]');
  if (!trigger) return;
  if (trigger.hasAttribute('data-close-dialog')) {
    event.preventDefault();
    trigger.closest('dialog')?.close();
  } else if (trigger.dataset.openDialog) {
    const dialog = document.getElementById(trigger.dataset.openDialog);
    if (!dialog) return;
    event.preventDefault();
    const component = trigger.dataset.componentId;
    if (component) dialog.querySelector('select[name=component_id]').value = component;
    show(dialog, trigger);
  } else if (trigger.dataset.deleteAction) {
    document.getElementById('delete-form').action = trigger.dataset.deleteAction;
    document.getElementById('confirm-delete-message').textContent = trigger.dataset.deleteMessage;
    show(confirmDialog, trigger);
  } else if (trigger.hasAttribute('data-password-modal')) {
    const dialog = document.getElementById('student-password-modal');
    if (!dialog) return;
    const hasPassword = trigger.dataset.hasPassword === 'true';
    dialog.querySelector('[data-pw-student-name]').textContent = trigger.dataset.studentName || '';
    dialog.querySelector('[data-pw-student-nisn]').textContent = `(${trigger.dataset.studentNisn || ''})`;
    const statusBadge = dialog.querySelector('[data-pw-status-badge]');
    statusBadge.className = `badge ${hasPassword ? 'accent' : 'gray'}`;
    statusBadge.textContent = hasPassword ? 'Kustom' : 'Bawaan (NISN)';
    dialog.querySelector('#student-password-form').action = trigger.dataset.passwordAction || '';
    dialog.querySelector('#student-password-reset-form').action = trigger.dataset.resetAction || '';
    dialog.querySelector('#student-password-reset-wrap').hidden = !hasPassword;
    const input = dialog.querySelector('#student-new-password');
    const toggle = dialog.querySelector('[data-password-toggle]');
    if (input) {
      input.value = '';
      input.type = 'password';
    }
    if (toggle) toggle.setAttribute('aria-pressed', 'false');
    show(dialog, trigger);
  }
});

function setOriginalSize(viewer, expanded) {
  viewer.classList.toggle('image-original', expanded);
  viewer.querySelector('[data-image-toggle]').setAttribute('aria-pressed', String(expanded));
  viewer.querySelector('[data-image-frame]').scrollTo(0, 0);
}

function initInlineImage(viewer) {
  viewer.querySelector('[data-image-toggle]').addEventListener('click', () => {
    setOriginalSize(viewer, !viewer.classList.contains('image-original'));
  });
}

function updateScoreInput(form) {
  const selected = form.elements.component_id.selectedOptions[0];
  form.elements.score.value = selected?.dataset.score || '';
  if (form.elements.note) form.elements.note.value = selected?.dataset.note || '';
}

function initGradeInput(form) {
  form.elements.component_id.addEventListener('change', () => updateScoreInput(form));
}

function initReview(review) {
  if (!review) return;
  const answers = Array.from(review.closest('main').querySelectorAll('[data-review-trigger]'));
  const previous = review.querySelector('[data-review-step="-1"]');
  const next = review.querySelector('[data-review-step="1"]');
  const image = review.querySelector('[data-review-image]');
  const imageStatus = review.querySelector('[data-review-image-status]');
  const noteStage = review.querySelector('[data-review-note-stage]');
  const noteStageBody = review.querySelector('[data-review-note-stage-body]');
  const gallery = review.querySelector('[data-review-gallery]');
  const galleryCount = review.querySelector('[data-review-gallery-count]');
  const galleryThumbs = review.querySelector('[data-review-thumbs]');
  const viewer = review.querySelector('[data-inline-image]');
  const frame = viewer.querySelector('[data-image-frame]');
  const original = viewer.querySelector('[data-image-toggle]');
  const gradeForm = review.querySelector('[data-submission-grade]');
  const gradeStatus = review.querySelector('[data-grade-status]');
  const gradeSettings = review.querySelector('[data-grade-settings]');
  const studentName = review.querySelector('[data-review-name]');
  const studentClass = review.querySelector('[data-review-class]');
  const componentSelect = gradeForm.elements.component_id;
  const scoreInput = gradeForm.elements.score;
  const noteInput = gradeForm.elements.note;
  const saveButton = gradeForm.querySelector('button[type="submit"]');
  const numberFormat = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
  let gradeRequest;
  let index = 0;

  function showGradeStatus(message, style = '') {
    gradeStatus.hidden = !message;
    gradeStatus.className = style ? `notice ${style}` : 'muted';
    gradeStatus.textContent = message;
  }

  function lockGradeForm(locked) {
    saveButton.disabled = scoreInput.disabled = componentSelect.disabled = locked;
    if (noteInput) noteInput.disabled = locked;
  }

  async function loadReviewDetails(url, name) {
    gradeRequest?.abort();
    gradeRequest = new AbortController();
    const { signal } = gradeRequest;
    gradeForm.hidden = true;
    gradeSettings.hidden = true;
    studentName.textContent = name || 'Memuat…';
    studentClass.textContent = 'Memuat…';
    gradeForm.action = url;
    lockGradeForm(false);
    showGradeStatus('Memuat komponen nilai…');
    try {
      const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error();
      const { components, student, images = [] } = await response.json();
      if (signal.aborted) return;
      studentName.textContent = student.name;
      studentClass.textContent = student.className;
      if (gallery && galleryThumbs && galleryCount) {
        galleryThumbs.replaceChildren();
        if (images.length > 1) {
          galleryCount.textContent = `${images.length} gambar dikirim`;
          images.forEach((src, pos) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'review-thumb';
            btn.textContent = `Gambar ${pos + 1}`;
            btn.setAttribute('aria-pressed', String(pos === 0));
            btn.addEventListener('click', () => {
              for (const sibling of galleryThumbs.querySelectorAll('.review-thumb')) {
                sibling.setAttribute('aria-pressed', String(sibling === btn));
              }
              setOriginalSize(viewer, false);
              frame.hidden = true;
              original.hidden = true;
              imageStatus.hidden = false;
              imageStatus.textContent = 'Memuat gambar…';
              image.src = src;
            });
            galleryThumbs.append(btn);
          });
          gallery.hidden = false;
        } else {
          gallery.hidden = true;
        }
      }
      if (!components.length) {
        gradeSettings.hidden = false;
        showGradeStatus('Tautkan tugas ini ke komponen nilai atau tambahkan komponen yang belum terhubung.');
        return;
      }
      componentSelect.replaceChildren();
      if (components.length > 1) componentSelect.add(new Option('Pilih komponen', ''));
      for (const item of components) {
        const option = new Option(`${item.name} · ${numberFormat.format(item.weight)}%`, item.id);
        option.dataset.score = item.score ?? '';
        option.dataset.note = item.note ?? '';
        componentSelect.add(option);
      }
      updateScoreInput(gradeForm);
      gradeForm.hidden = false;
      showGradeStatus('');
    } catch {
      if (!signal.aborted) {
        studentName.textContent = name || '—';
        studentClass.textContent = '—';
        showGradeStatus('Identitas siswa dan komponen nilai gagal dimuat. Buka ulang pratinjau.', 'error');
      }
    }
  }

  gradeForm.addEventListener('submit', async event => {
    event.preventDefault();
    const { signal } = gradeRequest;
    const body = new URLSearchParams(new FormData(gradeForm));
    const selected = componentSelect.selectedOptions[0];
    lockGradeForm(true);
    showGradeStatus('Menyimpan nilai…');
    try {
      const response = await fetch(gradeForm.action, { method: 'POST', body, headers: { Accept: 'application/json' } });
      const result = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        showGradeStatus(result.message || 'Nilai gagal disimpan.', 'error');
        return;
      }
      selected.dataset.score = result.score;
      selected.dataset.note = result.note ?? '';
      updateScoreInput(gradeForm);
      showGradeStatus(result.message, 'success');
    } catch {
      if (!signal.aborted) showGradeStatus('Status penyimpanan belum dapat dipastikan. Buka ulang pratinjau untuk mengecek.', 'error');
    } finally {
      if (!signal.aborted) lockGradeForm(false);
    }
  });

  function renderLinkified(container, text) {
    container.replaceChildren();
    if (!text) {
      container.textContent = '—';
      return;
    }
    const regex = /https?:\/\/[^\s<>"']+/g;
    let last = 0;
    for (const match of text.matchAll(regex)) {
      if (match.index > last) {
        container.append(document.createTextNode(text.slice(last, match.index)));
      }
      const trimmed = match[0].match(/^(.*?)([.,);]+)$/);
      const url = trimmed ? trimmed[1] : match[0];
      const trailing = trimmed ? trimmed[2] : '';
      if (url) {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.rel = 'noopener noreferrer';
        anchor.textContent = url;
        container.append(anchor);
      }
      if (trailing) container.append(document.createTextNode(trailing));
      last = match.index + match[0].length;
    }
    if (last < text.length) {
      container.append(document.createTextNode(text.slice(last)));
    }
  }

  function showAnswer(position) {
    const answer = answers[position];
    if (!answer) return;
    index = position;
    previous.disabled = index === 0;
    next.disabled = index === answers.length - 1;
    review.querySelector('[data-review-position]').textContent = `${index + 1} dari ${answers.length} jawaban`;
    for (const field of ['task', 'nisn', 'time']) {
      review.querySelector(`[data-review-${field}]`).textContent = answer.dataset[field] || '—';
    }
    renderLinkified(review.querySelector('[data-review-note]'), answer.dataset.note || '');
    review.querySelector('[data-review-grade]').href = `/admin/nilai/${answer.dataset.studentId}`;
    review.querySelector('[data-review-detail]').href = answer.href;
    review.querySelector('.review-details')?.scrollTo(0, 0);
    void loadReviewDetails(`${answer.href}/nilai`, answer.dataset.studentName);

    setOriginalSize(viewer, false);
    frame.hidden = true;
    original.hidden = true;
    if (gallery) gallery.hidden = true;
    if (galleryThumbs) galleryThumbs.replaceChildren();
    if (noteStage) noteStage.hidden = true;
    if (answer.dataset.hasImage === 'true') {
      imageStatus.hidden = false;
      imageStatus.textContent = 'Memuat gambar…';
      image.alt = `Jawaban NISN ${answer.dataset.nisn} untuk ${answer.dataset.task}`;
      image.src = `${answer.href}/gambar`;
    } else if (answer.dataset.note && noteStage && noteStageBody) {
      image.removeAttribute('src');
      imageStatus.hidden = true;
      renderLinkified(noteStageBody, answer.dataset.note);
      noteStage.hidden = false;
    } else {
      image.removeAttribute('src');
      imageStatus.hidden = false;
      imageStatus.textContent = 'Gambar tidak tersedia.';
    }
  }

  image.addEventListener('load', () => {
    if (!image.getAttribute('src')) return;
    frame.hidden = false;
    original.hidden = false;
    imageStatus.hidden = true;
  });
  image.addEventListener('error', () => {
    if (image.getAttribute('src')) imageStatus.textContent = 'Gambar tidak dapat dimuat.';
  });
  answers.forEach((answer, position) => answer.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showAnswer(position);
    show(review, answer);
  }));
  previous.addEventListener('click', () => showAnswer(index - 1));
  next.addEventListener('click', () => showAnswer(index + 1));
  review.addEventListener('keydown', event => {
    if (event.target.closest('input, select, textarea, [data-image-frame]')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      showAnswer(index + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  review.addEventListener('close', () => {
    image.removeAttribute('src');
    gradeRequest?.abort();
  });
}

function initAdminFileDrop(box) {
  const input = box.querySelector('input[type="file"]');
  const label = box.querySelector('[data-file-label]');
  if (!input || !label) return;
  const fallback = label.textContent;
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    if (!files.length) {
      label.textContent = fallback;
      box.classList.remove('has-file');
      return;
    }
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const sizeText = totalBytes >= 1024 * 1024
      ? `${(totalBytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`
      : `${Math.max(1, Math.round(totalBytes / 1024))} KB`;
    label.textContent = files.length === 1
      ? `${files[0].name} (${sizeText})`
      : `${files.length} berkas dipilih (total ${sizeText})`;
    box.classList.add('has-file');
  });
}

function initGradeImport(root) {
  const select = root.querySelector('[data-grade-template-select]');
  const link = root.querySelector('[data-grade-template-link]');
  if (!select || !link) return;
  const [all, ...classes] = select.form.querySelectorAll('[data-class-checklist] input[type="checkbox"]');
  const choices = [all, ...classes];

  function updateClasses() {
    const eligible = JSON.parse(select.selectedOptions[0]?.dataset.gradeClasses || 'null');
    for (const input of classes) {
      input.disabled = Boolean(eligible && !eligible.includes(input.value));
      input.closest('label').hidden = input.disabled;
      input.checked = Boolean(eligible) && !input.disabled;
    }
    all.checked = !classes.some(input => input.checked);
  }

  function updateTemplateLink() {
    const selected = choices.filter(input => input.checked && !input.disabled);
    if (!selected.length) {
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
      return;
    }
    const params = new URLSearchParams({ class_checklist: '1' });
    if (select.value) params.set('komponen', select.value);
    for (const input of selected) params.append('class_name', input.value);
    link.href = '/admin/nilai/template.xlsx?' + params;
    link.removeAttribute('aria-disabled');
  }

  select.form.addEventListener('change', event => {
    if (event.target === select) updateClasses();
    updateTemplateLink();
  });
  updateClasses();
  updateTemplateLink();
}

function initJournalAttendance(form) {
  if (!form) return;
  const classSelect = form.elements.class_name;
  const content = form.querySelector('[data-attendance-content]');
  const message = form.querySelector('[data-attendance-message]');
  const retry = form.querySelector('[data-attendance-retry]');
  const save = form.querySelector('button[type="submit"]');
  const rosters = new Map();
  if (content.firstElementChild && !save.disabled) rosters.set(classSelect.value, content.firstElementChild);
  let request;

  function setMessage(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  async function loadRoster() {
    request?.abort();
    const className = classSelect.value;
    retry.hidden = true;
    if (rosters.has(className)) {
      content.replaceChildren(rosters.get(className));
      setMessage('');
      save.disabled = false;
      return;
    }

    content.replaceChildren();
    save.disabled = true;
    if (!className) {
      setMessage('Pilih kelas untuk menampilkan siswa.');
      return;
    }

    const controller = new AbortController();
    request = controller;
    setMessage('Memuat daftar siswa…');
    try {
      const response = await fetch('/admin/jurnal/daftar-siswa?' + new URLSearchParams({ kelas: className }), {
        signal: controller.signal, cache: 'no-store'
      });
      if (response.status === 404) {
        if (!controller.signal.aborted) setMessage('Belum ada siswa aktif di kelas ini.');
        return;
      }
      if (!response.ok) throw Error('Roster unavailable');
      const markup = new DOMParser().parseFromString(await response.text(), 'text/html');
      if (controller.signal.aborted) return;
      const roster = markup.querySelector('[data-journal-roster]');
      if (!roster) throw Error('Roster unavailable');
      rosters.set(className, roster);
      content.replaceChildren(roster);
      setMessage('');
      save.disabled = false;
    } catch {
      if (controller.signal.aborted) return;
      setMessage('Daftar siswa gagal dimuat.');
      retry.hidden = false;
    }
  }

  classSelect.addEventListener('change', loadRoster);
  retry.addEventListener('click', loadRoster);
  content.addEventListener('change', event => {
    const selected = event.target;
    const row = selected.closest('[data-attendance-row]');
    if (!row || !selected.matches('input[type="checkbox"]')) return;
    if (selected.checked) {
      for (const other of row.querySelectorAll('input:checked')) {
        if (other !== selected) other.checked = false;
      }
    }
    const totals = { hadir: 0, sakit: 0, izin: 0, alpa: 0 };
    for (const student of content.querySelectorAll('[data-attendance-row]')) {
      totals[student.querySelector('input:checked')?.name || 'hadir']++;
    }
    for (const count of content.querySelectorAll('[data-attendance-count]')) {
      count.textContent = totals[count.dataset.attendanceCount];
    }
  });
}

function initAdminContent(root) {
  initReview(root.querySelector('#submission-preview'));
  for (const viewer of root.querySelectorAll('[data-inline-image]')) initInlineImage(viewer);
  for (const form of root.querySelectorAll('[data-submission-grade]')) initGradeInput(form);
  for (const box of root.querySelectorAll('[data-file-drop]')) initAdminFileDrop(box);

  const scopeSelect = root.querySelector('.scope-bar select[name="kelas"]');
  if (scopeSelect?.form) scopeSelect.addEventListener('change', () => scopeSelect.form.requestSubmit());

  initGradeImport(root);
  initJournalAttendance(root.querySelector('[data-journal-form]'));
}

document.addEventListener('change', event => {
  const choice = event.target;
  if (!choice.matches('[data-class-checklist] input[type="checkbox"]:checked')) return;
  const group = choice.closest('[data-class-checklist]');
  for (const other of group.querySelectorAll('input[type="checkbox"]:checked')) {
    if (Boolean(choice.value) !== Boolean(other.value)) other.checked = false;
  }
}, true);

initAdminContent(document);
document.addEventListener('portal:updated', event => initAdminContent(event.target));

for (const logoutForm of document.querySelectorAll('form[action="/keluar"]')) {
  logoutForm.addEventListener('submit', () => {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('ifsmaba_')) localStorage.removeItem(k);
      }
    } catch {
      // Ignore storage errors
    }
  });
}
