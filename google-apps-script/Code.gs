const MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function response_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function equal_(expected, actual) {
  if (typeof actual !== 'string' || expected.length !== actual.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return difference === 0;
}

function getFolderFile_(id, folder, allowTrashed) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new Error('Invalid file');
  const file = DriveApp.getFileById(id);
  const parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === folder.getId() && (allowTrashed || !file.isTrashed()) &&
        /^tugas-[a-f0-9-]{36}\.(jpg|png|webp)$/.test(file.getName())) return file;
  }
  throw new Error('Invalid file');
}

function doPost(event) {
  try {
    if (!event || !event.postData || event.postData.length > Math.ceil(MAX_BYTES / 3) * 4 + 4096) {
      return response_({ ok: false });
    }
    const config = PropertiesService.getScriptProperties();
    const expected = config.getProperty('SHARED_SECRET') || '';
    const data = JSON.parse(event.postData.contents);
    if (expected.length < 32 || !equal_(expected, data.secret)) return response_({ ok: false });
    const folder = DriveApp.getFolderById(config.getProperty('FOLDER_ID'));
    if (folder.isTrashed()) return response_({ ok: false });
    switch (data.action) {
      case 'ping':
        return response_({ ok: true });
      case 'upload': {
        const extension = IMAGE_TYPES[data.type];
        if (!Object.prototype.hasOwnProperty.call(IMAGE_TYPES, data.type) || typeof data.name !== 'string' ||
            !/^tugas-[a-f0-9-]{36}\.(jpg|png|webp)$/.test(data.name) ||
            !data.name.endsWith('.' + extension) || typeof data.base64 !== 'string') {
          return response_({ ok: false });
        }
        const bytes = Utilities.base64Decode(data.base64);
        if (!bytes.length || bytes.length > MAX_BYTES) return response_({ ok: false });
        const file = folder.createFile(Utilities.newBlob(bytes, data.type, data.name));
        return response_({ ok: true, id: file.getId() });
      }
      case 'read': {
        const file = getFolderFile_(data.id, folder);
        if (file.getSize() > MAX_BYTES) return response_({ ok: false });
        return response_({ ok: true, base64: Utilities.base64Encode(file.getBlob().getBytes()) });
      }
      case 'remove':
        const fileToRemove = getFolderFile_(data.id, folder, true);
        if (!fileToRemove.isTrashed()) fileToRemove.setTrashed(true);
        return response_({ ok: true });
      default:
        return response_({ ok: false });
    }
  } catch (_) {
    return response_({ ok: false });
  }
}
