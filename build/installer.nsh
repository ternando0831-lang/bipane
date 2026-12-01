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

; $R6 = 1 when the command in KEY (default value) runs a program in this copy's folder ($INSTDIR\...), quoted or not;
; 0 otherwise (another copy installed elsewhere, a development run, none). An uninstall takes back only its own copy's
; registration: removing the other one's left that copy's folders opening nowhere (R4).
!macro exploreMeOwnsCommand KEY
  Push $0
  Push $2
  Push $3
  StrCpy $R6 0
  ClearErrors
  ReadRegStr $0 HKCU "${KEY}" ""
  ${IfNot} ${Errors}
    StrLen $2 "$\"$INSTDIR\"
    StrCpy $3 $0 $2
    ${If} $3 == "$\"$INSTDIR\"
      StrCpy $R6 1
    ${Else}
      StrLen $2 "$INSTDIR\"
      StrCpy $3 $0 $2
      ${If} $3 == "$INSTDIR\"
        StrCpy $R6 1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $3
  Pop $2
  Pop $0
!macroend

!macro exploreMeRestoreFolders CLS
  !insertmacro exploreMeOwnsCommand "Software\Classes\${CLS}\shell\ExploreMe\command"
  ${If} $R6 == 1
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
  ${EndIf}
!macroend

; Win+E back to Explorer if "Win+E opens Explore Me" is on (native/exploreme-shell/WinE.cs writes the same keys): the
; command and DelegateExecute from before ours come back from where they were kept (none kept: there were none).
; (the keys are defines a test script may set first: makensis builds the macros on keys of its own)
!ifndef EM_WINE_CLSID
  !define EM_WINE_CLSID "Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}"
!endif
!define EM_WINE "${EM_WINE_CLSID}\shell\opennewwindow"
!macro exploreMeRestoreWinE
  ; the uninstaller is a 32-bit program, and WOW64 sends a 32-bit one's HKCU\Software\Classes\CLSID elsewhere
  ; (Wow6432Node): the keys the 64-bit helper wrote are only seen through the 64-bit view
  SetRegView 64
  ReadRegStr $0 HKCU "${EM_WINE}" "ExploreMe"
  !insertmacro exploreMeOwnsCommand "${EM_WINE}\command"
  ${If} $0 == "1"
  ${AndIf} $R6 == 1
    ClearErrors
    ReadRegStr $1 HKCU "${EM_WINE}" "ExploreMePreviousCommand"
    ${If} ${Errors}
      DeleteRegValue HKCU "${EM_WINE}\command" ""
    ${Else}
      ; WinE.cs kept it with its type: a command with %VARIABLES% is an expandable string (written back as a plain one,
      ; they were never expanded). NSIS cannot read a value's type, so a % in it says which it was
      StrCpy $2 0
      StrCpy $3 0
      StrLen $4 $1
      ${DoWhile} $3 < $4
        StrCpy $5 $1 1 $3
        ${If} $5 == "%"
          StrCpy $2 1
          ${Break}
        ${EndIf}
        IntOp $3 $3 + 1
      ${Loop}
      ${If} $2 == 1
        WriteRegExpandStr HKCU "${EM_WINE}\command" "" $1
      ${Else}
        WriteRegStr HKCU "${EM_WINE}\command" "" $1
      ${EndIf}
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
!ifndef EM_RUN
  !define EM_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!endif
!ifndef EM_RUN_APPROVED
  !define EM_RUN_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!endif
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

; ---- install ----
; A copy updated from Explore Me (0.10.x and before): its exe is gone, now ${APP_EXECUTABLE_FILENAME}, and what it had
; registered still runs the old one: folders opened from Windows, Win+E and the start at sign-in failed until the app
; was started by hand (an update installed when the app quits starts nothing afterwards). Each value that runs the old
; exe of this folder is pointed at the new one, the rest of it kept (R4); the app's own repair on its next start does the
; rest (the verb's label).
!ifndef EM_OLD_EXE
  !define EM_OLD_EXE "Explore Me.exe"
!endif
!macro exploreMeRepoint KEY NAME
  ClearErrors
  ReadRegStr $0 HKCU "${KEY}" "${NAME}"
  ${IfNot} ${Errors}
    StrLen $2 "$\"$INSTDIR\${EM_OLD_EXE}$\""
    StrCpy $3 $0 $2
    ${If} $3 == "$\"$INSTDIR\${EM_OLD_EXE}$\""
      StrCpy $4 $0 "" $2
      WriteRegStr HKCU "${KEY}" "${NAME}" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\"$4"
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend

!ifndef EM_FOLDER_CLASSES
  !define EM_DIR_VERB "Software\Classes\Directory\shell\ExploreMe"
  !define EM_DRIVE_VERB "Software\Classes\Drive\shell\ExploreMe"
!endif
!macro exploreMeRepointAll
  !insertmacro exploreMeRepoint "${EM_DIR_VERB}\command" ""
  !insertmacro exploreMeRepoint "${EM_DIR_VERB}" "Icon"
  !insertmacro exploreMeRepoint "${EM_DRIVE_VERB}\command" ""
  !insertmacro exploreMeRepoint "${EM_DRIVE_VERB}" "Icon"
  ; (written by the 64-bit helper and by Electron: seen through the 64-bit view, as in the uninstall above)
  SetRegView 64
  !insertmacro exploreMeRepoint "${EM_WINE}\command" ""
  !insertmacro exploreMeRepoint "${EM_RUN}" "dev.terua.exploreme"
  SetRegView lastused
!macroend

; ---- update: into the copy that is running ----
; An update (electron-updater runs this with --updated) goes where the registry says (HKCU\Software\<GUID>
; InstallLocation), or into %LOCALAPPDATA%\Programs\${APP_FILENAME} when that is gone. It was gone after an update cut
; off by a restart, as it seemed (2026-09-26), and again when 0.16.0 came; a copy updated from Explore Me lives in
; Programs\Explore Me: 0.16.0 went into a second copy in Programs\Bipane, and each later update into whichever folder
; was registered last, while the taskbar or the Dock started the other copy, which stayed on its version (2026-10-15).
; The app says where it runs (src/main/updater.ts, EXPLOREME_UPDATE_DIR, only just before it starts this): the update
; goes there, and the registration is pointed at that copy first, so that the old version taken out is this copy's
; (its own uninstaller, on its own folder) and its shortcuts are kept as on any update. Another copy is not touched.
!macro customInit
  ${If} ${isUpdated}
  ${AndIf} $installMode == "CurrentUser"
    Push $0
    Push $1
    ReadEnvStr $0 EXPLOREME_UPDATE_DIR
    ; (an installed copy only, its uninstaller there: a packaged folder that was never installed — dist\win-unpacked
    ; started for a test — took the real installation's registration and its updates: R5)
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0\${APP_EXECUTABLE_FILENAME}"
    ${AndIf} ${FileExists} "$0\${UNINSTALL_FILENAME}"
      StrCpy $INSTDIR $0
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $1 != $INSTDIR
        WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
        ; (gone with the rest: an update keeps the shortcuts, as it would have)
        ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" KeepShortcuts
        ${If} $1 == ""
          WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" KeepShortcuts "true"
        ${EndIf}
        WriteRegStr HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString '"$INSTDIR\${UNINSTALL_FILENAME}" /currentuser'
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  ${EndIf}
!macroend

!macro customInstall
  ; (on every install, not only an update's: the old exe of this folder is gone either way)
  !insertmacro exploreMeRepointAll
  ; SHCNE_ASSOCCHANGED: Explorer drops its cached verbs
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ; what starts afterwards ("restart to update", the finish page's checkbox) is the copy just installed: the template
  ; starts the start menu's shortcut, which can be another copy's (2026-10-13: the update went into Programs\Explore Me
  ; while the shortcut was Programs\Bipane's, still on the old version)
  StrCpy $launchLink "$appExe"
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
    ; would otherwise stay behind after the app is gone. By this build's package name (the real app's is explore-me):
    ; written out, a test build's uninstaller removed the real app's cache and left its own (2026-10-04).
    ; In a per-machine ("all") install, switch shell var context to current so $LOCALAPPDATA points to the user's cache.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
    !else
      RMDir /r "$LOCALAPPDATA\explore-me-updater"
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
    ; the uninstaller works with $INSTDIR as its current directory (electron-builder's un.onInit), so the folder
    ; itself survives its files: step out of it and remove it (only when empty)
    SetOutPath $TEMP
    RMDir $INSTDIR
  ${endIf}
!macroend
