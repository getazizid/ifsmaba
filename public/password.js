function initPasswordToggles(root) {
  for (const toggle of root.querySelectorAll('[data-password-toggle]')) {
    const password = document.getElementById(toggle.getAttribute('aria-controls'));
    if (!password) continue;
    toggle.hidden = false;

    toggle.addEventListener('click', () => {
      const visible = password.type === 'password';
      password.type = visible ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(visible));
    });
  }
}

initPasswordToggles(document);
document.addEventListener('portal:updated', event => initPasswordToggles(event.target));

const newPassword = document.getElementById('new_password');
const confirmPassword = document.getElementById('confirm_password');
const lengthRule = document.querySelector('[data-pw-rule="length"]');
const matchRule = document.querySelector('[data-pw-rule="match"]');

if (newPassword && confirmPassword && (lengthRule || matchRule)) {
  function syncPasswordRules() {
    const value = newPassword.value;
    const lengthOk = value.length >= 12 && value.length <= 200 && value.trim().length > 0;
    const matchOk = value.length > 0 && value === confirmPassword.value;
    lengthRule?.classList.toggle('is-valid', lengthOk);
    matchRule?.classList.toggle('is-valid', matchOk);
  }
  newPassword.addEventListener('input', syncPasswordRules);
  confirmPassword.addEventListener('input', syncPasswordRules);
}
