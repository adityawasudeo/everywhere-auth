#!/bin/sh
set -eu

# Preserve electron-builder default binary symlink and AppArmor cleanup
if command -v update-alternatives >/dev/null 2>&1; then
  update-alternatives --remove 'everywhere-auth' '/opt/Everywhere Auth/everywhere-auth' >/dev/null 2>&1 || true
fi

if [ -f '/etc/apparmor.d/everywhere-auth' ]; then
  if command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser -R '/etc/apparmor.d/everywhere-auth' >/dev/null 2>&1 || true
  fi
  rm -f '/etc/apparmor.d/everywhere-auth' || true
fi

case "${1:-}" in
  purge)
    rm -rf /etc/everywhere-auth || true
    if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
      # Strictly validate username to prevent option/command injection
      case "${SUDO_USER}" in
        *[!a-z0-9_.-]*|-*)
          echo "Everywhere Auth purged. To remove local user vault data, delete ~/.config/Everywhere Auth"
          exit 0
          ;;
      esac

      USER_HOME="$(getent passwd -- "${SUDO_USER}" | cut -d: -f6 || true)"
      if [ -n "${USER_HOME}" ] && [ "${USER_HOME}" != "/" ] && [ ! -L "${USER_HOME}" ]; then
        CONFIG_DIR="${USER_HOME}/.config"
        TARGET_DIR="${CONFIG_DIR}/Everywhere Auth"
        if [ -d "${CONFIG_DIR}" ] && [ ! -L "${CONFIG_DIR}" ] && [ -d "${TARGET_DIR}" ] && [ ! -L "${TARGET_DIR}" ]; then
          if command -v runuser >/dev/null 2>&1; then
            runuser -u "${SUDO_USER}" -- rm -rf -- "${TARGET_DIR}" || true
          else
            su -s /bin/sh "${SUDO_USER}" -c 'rm -rf -- "$1"' _ "${TARGET_DIR}" || true
          fi
        fi
      fi
    else
      echo "Everywhere Auth purged. To remove local user vault data, delete ~/.config/Everywhere Auth"
    fi
    ;;
esac

exit 0
