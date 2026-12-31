!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$APPDATA\Everywhere Auth"
    RMDir /r "$LOCALAPPDATA\Everywhere Auth"
    RMDir /r "$LOCALAPPDATA\everywhere-auth-updater"
    RMDir /r "$LOCALAPPDATA\everywhere-auth-desktop-updater"
  ${endIf}
!macroend
