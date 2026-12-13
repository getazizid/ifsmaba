export const classLevels = new Map(['X', 'XI', 'XII'].map(level => [`rombel-${level}`, level]));

export function resolveClassScope(value, options) {
  if (value === '') return { value, label: 'Semua kelas', classNames: null };
  const level = classLevels.get(value);
  if (level) {
    const classNames = options.map(item => item.class_name).filter(className => {
      const match = className.trim().match(/^(?:kelas\s+)?(XII|XI|X)(?=$|[\s._/\d-])/i);
      return match?.[1].toUpperCase() === level;
    });
    return { value, level, label: `Semua Rombel ${level}`, classNames };
  }
  if (options.some(item => item.class_name === value)) return { value, label: value, classNames: [value] };
  return null;
}

export function classCondition(column, classNames) {
  if (classNames === null) return { sql: '1 = 1', params: [] };
  if (!classNames.length) return { sql: '1 = 0', params: [] };
  return { sql: `${column} IN (${classNames.map(() => '?').join(', ')})`, params: classNames };
}
