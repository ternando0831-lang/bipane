; Explore Me - NSIS additions (electron-builder "nsis.include"). ASCII only.
;
; Uninstall: give folders back to Explorer if "Open folders with Explore Me" is on (native/exploreme-shell/DefaultFm.cs
; writes the same keys). Not on an update: electron-builder runs the old uninstaller silently then, and the new
; version lands at the same path, so the registration stays valid.

; Delete KEY (under HKCU) only when nothing is left in it: no default value, no named value, no subkey. This NSIS's
; DeleteRegKey /ifempty looks at subkeys only: a key that still held another program's command (put back just
; before) went too. The default value is asked for by itself: its name is empty, so EnumRegValue cannot tell it apart
; from the end of the list.
!macro exploreMeDeleteIfEmpty KEY
  Push $R7
  Push $R8
  Push $R9
  ClearErrors
  ReadRegStr $R7 HKCU "${KEY}" ""
  ${If} ${Errors}
    EnumRegValue $R8 HKCU "${KEY}" 0
    EnumRegKey $R9 HKCU "${KEY}" 0
    ${If} $R8 == ""
    ${AndIf} $R9 == ""
      DeleteRegKey HKCU "${KEY}"
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $R9
  Pop $R8
  Pop $R7
!macroend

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
  !insertmacro exploreMeDeleteIfEmpty "Software\Classes\${CLS}\shell"
  !insertmacro exploreMeDeleteIfEmpty "Software\Classes\${CLS}"
!macroend

; Win+E back to Explorer if "Win+E opens Explore Me" is on (native/exploreme-shell/WinE.cs writes the same keys): the
; command and DelegateExecute from before ours come back from where they were kept (none kept: there were none).
!define EM_WINE_CLSID "Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}"
!define EM_WINE "${EM_WINE_CLSID}\shell\opennewwindow"
!macro exploreMeRestoreWinE
  ; the uninstaller is a 32-bit program, and WOW64 sends a 32-bit one's HKCU\Software\Classes\CLSID elsewhere
  ; (Wow6432Node): the keys the 64-bit helper wrote are only seen through the 64-bit view
  SetRegView 64
  ReadRegStr $0 HKCU "${EM_WINE}" "ExploreMe"
  ${If} $0 == "1"
    ClearErrors
    ReadRegStr $1 HKCU "${EM_WINE}" "ExploreMePreviousCommand"
    ${If} ${Errors}
      DeleteRegValue HKCU "${EM_WINE}\command" ""
    ${Else}
      WriteRegStr HKCU "${EM_WINE}\command" "" $1
    ${EndIf}
    ClearErrors
    ReadRegStr $2 HKCU "${EM_WINE}" "ExploreMePreviousDelegate"
    ${If} ${Errors}
      DeleteRegValue HKCU "${EM_WINE}\command" "DelegateExecute"
    ${Else}
      WriteRegStr HKCU "${EM_WINE}\command" "DelegateExecute" $2
    ${EndIf}
    DeleteRegValue HKCU "${EM_WINE}" "ExploreMe"
    DeleteRegValue HKCU "${EM_WINE}" "ExploreMePreviousCommand"
    DeleteRegValue HKCU "${EM_WINE}" "ExploreMePreviousDelegate"
    ; turning it on created these (HKCU has none of them by default); only removed when nothing else is there
    !insertmacro exploreMeDeleteIfEmpty "${EM_WINE}\command"
    !insertmacro exploreMeDeleteIfEmpty "${EM_WINE}"
    !insertmacro exploreMeDeleteIfEmpty "${EM_WINE_CLSID}\shell"
    !insertmacro exploreMeDeleteIfEmpty "${EM_WINE_CLSID}"
  ${EndIf}
  SetRegView lastused
!macroend

; "Start when I sign in" (src/main/resident.ts: Electron's setLoginItemSettings writes it under the AppUserModelId):
; the Run entry, and the one Windows keeps when it is switched off in Settings > Apps > Startup. Only when it runs this
; copy (another copy of Explore Me installed elsewhere writes its own under the same name).
!define EM_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define EM_RUN_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!macro exploreMeRemoveLoginItem NAME
  SetRegView 64
  ClearErrors
  ReadRegStr $0 HKCU "${EM_RUN}" "${NAME}"
  ${IfNot} ${Errors}
    ; the exe, quoted (a path with a space) or not
    StrLen $2 "$\"$INSTDIR\"
    StrCpy $3 $0 $2
    StrLen $4 "$INSTDIR\"
    StrCpy $5 $0 $4
    ${If} $3 == "$\"$INSTDIR\"
    ${OrIf} $5 == "$INSTDIR\"
      DeleteRegValue HKCU "${EM_RUN}" "${NAME}"
      DeleteRegValue HKCU "${EM_RUN_APPROVED}" "${NAME}"
    ${EndIf}
  ${EndIf}
  ClearErrors
  SetRegView lastused
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro exploreMeRestoreFolders "Directory"
    !insertmacro exploreMeRestoreFolders "Drive"
    !insertmacro exploreMeRestoreWinE
    !insertmacro exploreMeRemoveLoginItem "dev.terua.exploreme"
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
