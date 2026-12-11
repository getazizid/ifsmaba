const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ACCEPTED_EXT = /\.(jpe?g|png|webp)$/i;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 10;
const STORE_PREFIX = 'ifsmaba_student_';

function readStore(key) {
  try {
    return localStorage.getItem(STORE_PREFIX + key);
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(STORE_PREFIX + key, value);
  } catch {
    // Ignore storage quota / privacy errors
  }
}

function removeStore(key) {
  try {
    localStorage.removeItem(STORE_PREFIX + key);
  } catch {
    // Ignore storage errors
  }
}

function clearStudentStore() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORE_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

function formatFileSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function isAllowedImage(file) {
  if (file.type) return ACCEPTED_TYPES.has(file.type.toLowerCase());
  return ACCEPTED_EXT.test(file.name || '');
}

// Clear cached student UI state on explicit logout
for (const logoutForm of document.querySelectorAll('form[action="/keluar"]')) {
  logoutForm.addEventListener('submit', clearStudentStore);
}

// Persist grade breakdown open/collapsed state
function initGradeDetails(gradeDetails) {
  if (!gradeDetails) return;
  const savedGradeOpen = readStore('grade_open');
  if (savedGradeOpen === 'false') gradeDetails.open = false;
  else if (savedGradeOpen === 'true') gradeDetails.open = true;
  gradeDetails.addEventListener('toggle', () => {
    writeStore('grade_open', String(gradeDetails.open));
  });
}

// Assignment filter tabs with persistence
function initAssignmentFilters(filterBar) {
  if (!filterBar) return;
  const buttons = Array.from(filterBar.querySelectorAll('[data-assignment-filter]'));
  const cards = Array.from(filterBar.parentElement.querySelectorAll('[data-assignment-card]'));
  const emptyNotice = filterBar.parentElement.querySelector('[data-filter-empty]');

  function applyFilter(filter, persist = true) {
    let visible = 0;
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.assignmentFilter === filter));
    }
    for (const card of cards) {
      const match = filter === 'all' || card.dataset.status === filter;
      card.hidden = !match;
      if (match) visible += 1;
    }
    if (emptyNotice) emptyNotice.hidden = visible > 0 || cards.length === 0;
    if (persist) writeStore('filter', filter);
  }

  const savedFilter = readStore('filter') || buttons.find(button => button.getAttribute('aria-pressed') === 'true')?.dataset.assignmentFilter;
  if (savedFilter && buttons.some(btn => btn.dataset.assignmentFilter === savedFilter)) {
    applyFilter(savedFilter, false);
  }

  filterBar.addEventListener('click', event => {
    const button = event.target.closest('[data-assignment-filter]');
    if (!button) return;
    applyFilter(button.dataset.assignmentFilter);
  });
}

// Multi-image upload slots, mode switching, draft persistence, and submit guard
function initStudentUpload(form) {
  const details = form.closest('details.upload');
  const draftKey = `draft_${form.getAttribute('action') || ''}`;
  const zone = form.querySelector('[data-upload-zone]');
  const slotsContainer = zone?.querySelector('[data-image-slots]');
  const addButton = zone?.querySelector('[data-add-image]');
  const modeGroup = form.querySelector('[data-submit-mode-group]');
  const noteInput = form.elements.note;
  const formError = form.querySelector('[data-form-error]');
  const submitButton = form.querySelector('button[type="submit"]');
  const slotCleaners = new WeakMap();
  const firstSlot = slotsContainer?.querySelector('[data-image-slot]');
  const slotTemplate = firstSlot ? firstSlot.cloneNode(true) : null;
  if (slotTemplate) {
    const tplInput = slotTemplate.querySelector('input[type="file"]');
    tplInput?.removeAttribute('id');
    tplInput?.removeAttribute('required');
  }

  function saveDraft() {
    const activeMode = modeGroup?.querySelector('[data-submit-mode][aria-pressed="true"]')?.dataset.submitMode || '';
    const note = noteInput?.value || '';
    const open = Boolean(details?.open);
    if (!note && !open && activeMode !== 'note') {
      removeStore(draftKey);
      return;
    }
    writeStore(draftKey, JSON.stringify({ open, mode: activeMode, note }));
  }

  function showFormError(message) {
    if (!formError) return;
    formError.textContent = message;
    formError.hidden = !message;
  }

  function syncSlots() {
    if (!slotsContainer) return;
    const slots = Array.from(slotsContainer.querySelectorAll('[data-image-slot]'));
    slots.forEach((slot, idx) => {
      const label = slot.querySelector('[data-slot-label]');
      const removeBtn = slot.querySelector('[data-slot-remove]');
      if (label) label.textContent = `Gambar ${idx + 1}`;
      if (removeBtn) removeBtn.hidden = slots.length <= 1;
    });
    if (addButton) {
      addButton.disabled = slots.length >= MAX_IMAGES;
      addButton.hidden = slots.length >= MAX_IMAGES;
    }
  }

  function bindSlot(slot) {
    const input = slot.querySelector('input[type="file"]');
    const preview = slot.querySelector('[data-upload-preview]');
    const previewImg = slot.querySelector('[data-upload-thumb]');
    const previewName = slot.querySelector('[data-upload-name]');
    const previewMeta = slot.querySelector('[data-upload-meta]');
    const errorBox = slot.querySelector('[data-upload-error]');
    const clearButton = slot.querySelector('[data-upload-clear]');
    const removeButton = slot.querySelector('[data-slot-remove]');
    const dropArea = slot.querySelector('[data-drop-area]');
    let activeReader = null;

    function abortReader() {
      if (activeReader) {
        activeReader.abort();
        activeReader = null;
      }
    }

    function resetPreview() {
      abortReader();
      if (previewImg) previewImg.removeAttribute('src');
      if (preview) preview.hidden = true;
      if (dropArea) dropArea.hidden = false;
    }

    function showError(message) {
      if (!errorBox) return;
      errorBox.textContent = message;
      errorBox.hidden = !message;
    }

    function clearSlot() {
      if (input) input.value = '';
      showError('');
      resetPreview();
    }

    slotCleaners.set(slot, clearSlot);

    function handleFile(file) {
      showError('');
      showFormError('');
      if (!file) {
        resetPreview();
        return;
      }
      if (!isAllowedImage(file)) {
        if (input) input.value = '';
        resetPreview();
        showError('Format berkas harus JPG, PNG, atau WebP.');
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        if (input) input.value = '';
        resetPreview();
        showError('Ukuran gambar melebihi batas maksimal 5 MB.');
        return;
      }
      abortReader();
      if (previewImg) {
        previewImg.removeAttribute('src');
        previewImg.alt = `Pratinjau ${file.name}`;
      }
      if (previewName) previewName.textContent = file.name;
      if (previewMeta) previewMeta.textContent = formatFileSize(file.size);
      if (preview) preview.hidden = false;
      if (dropArea) dropArea.hidden = true;

      const reader = new FileReader();
      activeReader = reader;
      reader.addEventListener('load', () => {
        if (activeReader !== reader) return;
        activeReader = null;
        if (previewImg && typeof reader.result === 'string') {
          previewImg.src = reader.result;
        }
      });
      reader.addEventListener('error', () => {
        if (activeReader !== reader) return;
        activeReader = null;
        showError('Pratinjau gambar gagal dimuat, namun berkas tetap siap dikirim.');
      });
      reader.readAsDataURL(file);
    }

    input?.addEventListener('change', () => handleFile(input.files?.[0]));

    clearButton?.addEventListener('click', () => {
      clearSlot();
      input?.focus();
    });

    removeButton?.addEventListener('click', () => {
      clearSlot();
      slot.remove();
      syncSlots();
    });

    if (dropArea) {
      for (const type of ['dragenter', 'dragover']) {
        dropArea.addEventListener(type, event => {
          event.preventDefault();
          dropArea.classList.add('is-dragover');
        });
      }
      for (const type of ['dragleave', 'drop']) {
        dropArea.addEventListener(type, event => {
          event.preventDefault();
          dropArea.classList.remove('is-dragover');
        });
      }
      dropArea.addEventListener('drop', event => {
        const file = event.dataTransfer?.files?.[0];
        if (!file || !input) return;
        try {
          const dt = new DataTransfer();
          dt.items.add(file);
          input.files = dt.files;
        } catch {
          // Fallback if DataTransfer assignment is unsupported
        }
        handleFile(file);
      });
    }
  }

  function applyMode(mode, focusNote = false) {
    if (!modeGroup) return;
    for (const item of modeGroup.querySelectorAll('[data-submit-mode]')) {
      item.setAttribute('aria-pressed', String(item.dataset.submitMode === mode));
    }
    showFormError('');
    if (mode === 'note') {
      if (zone) zone.hidden = true;
      if (slotsContainer) {
        const slots = Array.from(slotsContainer.querySelectorAll('[data-image-slot]'));
        for (const extra of slots.slice(1)) {
          slotCleaners.get(extra)?.();
          extra.remove();
        }
        if (slots[0]) slotCleaners.get(slots[0])?.();
        syncSlots();
      }
      if (noteInput) {
        noteInput.required = true;
        if (focusNote) noteInput.focus();
      }
    } else {
      if (zone) zone.hidden = false;
      if (noteInput) noteInput.required = false;
    }
  }

  if (firstSlot) {
    bindSlot(firstSlot);
    syncSlots();
  }

  addButton?.addEventListener('click', () => {
    if (!slotsContainer || !slotTemplate) return;
    const count = slotsContainer.querySelectorAll('[data-image-slot]').length;
    if (count >= MAX_IMAGES) return;
    const nextSlot = slotTemplate.cloneNode(true);
    slotsContainer.append(nextSlot);
    bindSlot(nextSlot);
    syncSlots();
    nextSlot.querySelector('input[type="file"]')?.focus();
  });

  modeGroup?.addEventListener('click', event => {
    const button = event.target.closest('[data-submit-mode]');
    if (!button) return;
    applyMode(button.dataset.submitMode, true);
    saveDraft();
  });

  details?.addEventListener('toggle', saveDraft);

  noteInput?.addEventListener('input', () => {
    if (noteInput.value.trim()) showFormError('');
    saveDraft();
  });

  // Restore saved draft state on load
  const rawDraft = readStore(draftKey);
  if (rawDraft) {
    try {
      const draft = JSON.parse(rawDraft);
      if (details && draft.open) details.open = true;
      if (draft.mode === 'note' || draft.mode === 'image') applyMode(draft.mode, false);
      if (noteInput && typeof draft.note === 'string' && draft.note) noteInput.value = draft.note;
    } catch {
      removeStore(draftKey);
    }
  }

  form.addEventListener('submit', event => {
    const mode = form.dataset.submissionMode || 'image_or_note';
    const fileInputs = Array.from(form.querySelectorAll('[data-image-slot] input[type="file"]'));
    const filledInputs = fileInputs.filter(input => Boolean(input.files?.length));
    const hasFile = filledInputs.length > 0;
    const hasNote = Boolean(noteInput?.value.trim());
    if (mode === 'image_required' && !hasFile) {
      event.preventDefault();
      showFormError('Pilih gambar jawaban terlebih dahulu.');
      return;
    }
    if (mode === 'note_only' && !hasNote) {
      event.preventDefault();
      showFormError('Isi catatan atau tautan jawaban terlebih dahulu.');
      return;
    }
    if (mode === 'image_or_note' && !hasFile && !hasNote) {
      event.preventDefault();
      showFormError('Pilih gambar jawaban atau isi catatan/tautan terlebih dahulu.');
      return;
    }
    for (const input of fileInputs) {
      if (!input.files?.length) input.disabled = true;
    }
    removeStore(draftKey);
    showFormError('');
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.classList.add('is-loading');
      submitButton.textContent = 'Mengirim jawaban…';
    }
  });
}

function initStudentContent(root) {
  initGradeDetails(root.querySelector('.grade-breakdown'));
  initAssignmentFilters(root.querySelector('[data-assignment-filters]'));
  for (const form of root.querySelectorAll('[data-upload-form]')) initStudentUpload(form);
}

initStudentContent(document);
document.addEventListener('portal:updated', event => initStudentContent(event.target));
