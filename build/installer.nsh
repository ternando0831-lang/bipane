; Explore Me - NSIS additions (electron-builder "nsis.include"). ASCII only.
;
; Uninstall: give folders back to Explorer if "Open folders with Explore Me" is on (native/exploreme-shell/DefaultFm.cs
; writes the same keys). Not on an update: electron-builder runs the old uninstaller silently then, and the new
; version lands at the same path, so the registration stays valid.

!macro exploreMeRestoreFolders CLS
  ReadRegStr $0 HKCU "Software\Classes\${CLS}\shell" ""
  ${If} $0 == "ExploreMe"
    ReadRegStr $1 HKCU "Software\Classes\${CLS}\shell\ExploreMe" "ExploreMePrevious"
    ${If} $1 == ""
      DeleteRegValue HKCU "Software\Classes\${CLS}\shell" ""
    ${Else}
      WriteRegStr HKCU "Software\Classes\${CLS}\shell" "" $1
    ${EndIf}
  ${EndIf}
  DeleteRegKey HKCU "Software\Classes\${CLS}\shell\ExploreMe"
  ; turning it on may have created these (HKCU has no Drive key by default); only removed when nothing else is there
  DeleteRegKey /ifempty HKCU "Software\Classes\${CLS}\shell"
  DeleteRegKey /ifempty HKCU "Software\Classes\${CLS}"
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro exploreMeRestoreFolders "Directory"
    !insertmacro exploreMeRestoreFolders "Drive"
    ; SHCNE_ASSOCCHANGED: Explorer drops its cached verbs
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
    ; electron-updater's downloads (a copy of the installer for differential updates, a pending one): ~160 MB that
    ; would otherwise stay behind after the app is gone
    RMDir /r "$LOCALAPPDATA\explore-me-updater"
    ; the uninstaller works with $INSTDIR as its current directory (electron-builder's un.onInit), so the folder
    ; itself survives its files: step out of it and remove it (only when empty)
    SetOutPath $TEMP
    RMDir $INSTDIR
  ${endIf}
!macroend
