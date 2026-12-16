; TodoEnUno-Portable.exe: a single file that runs without installing.
;
; The app is a folder of several hundred MB (Electron and FFmpeg), and Windows can only run programs that
; are files on disk. A portable that unpacks it on every start takes seconds, or a minute on a hard disk,
; so this one unpacks each version once, into the user's local app folder, and after that only starts it.
; Older versions are removed when a newer one is unpacked.
;
; Built by scripts/portable.mjs, which passes APP_DIR (the unpacked app), VERSION, OUT_FILE, SPLASH and ICON.

Unicode true
; Not solid: each file is unpacked straight to its place, and the quick start reads only what it needs.
SetCompressor lzma
RequestExecutionLevel user
CRCCheck off
WindowIcon off
AutoCloseWindow true
ShowInstDetails nevershow
Name "TodoEnUno"
OutFile "${OUT_FILE}"
Icon "${ICON}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "TodoEnUno"
VIAddVersionKey "FileDescription" "TodoEnUno"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Javier Stiven Martínez Cáceres"

!include "FileFunc.nsh"

!define ROOT "$LOCALAPPDATA\TodoEnUno-Portable"
!define READY "listo.txt"

Var Dir

; Starts the unpacked app with the parameters this file got and the variables the app reads to know it
; is the portable (electron/main.js offers this same file when there is an update).
Function Launch
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_FILE", "$EXEPATH").r0'
  ${GetParameters} $R0
  Exec '"$Dir\TodoEnUno.exe" $R0'
FunctionEnd

Function .onInit
  SetShellVarContext current
  ; A second double-click while the first one is still unpacking would delete what it is writing.
  System::Call 'kernel32::CreateMutex(p 0, i 0, t "TodoEnUno-Portable-${VERSION}") p .r0 ?e'
  Pop $1
  StrCmp $1 183 0 +2 ; ERROR_ALREADY_EXISTS
    Quit
  StrCpy $Dir "${ROOT}\${VERSION}"
  ; Already unpacked and complete: start at once, without showing anything.
  IfFileExists "$Dir\${READY}" 0 +3
    Call Launch
    Quit
FunctionEnd

Function .onGUIInit
  InitPluginsDir
  File /oname=$PLUGINSDIR\splash.bmp "${SPLASH}"
  BgImage::SetBg $PLUGINSDIR\splash.bmp
  BgImage::Redraw
FunctionEnd

Section
  HideWindow
  ; A folder without the mark was left by an unpacking that did not finish.
  RMDir /r "$Dir"
  SetOutPath "$Dir"
  File /r "${APP_DIR}\*.*"
  FileOpen $0 "$Dir\${READY}" w
  FileWrite $0 "${VERSION}"
  FileClose $0

  ; Earlier versions. One that is still open stays until the next time.
  FindFirst $1 $2 "${ROOT}\*"
  loop:
    StrCmp $2 "" done
    StrCmp $2 "." next
    StrCmp $2 ".." next
    StrCmp $2 "${VERSION}" next
    RMDir /r "${ROOT}\$2"
  next:
    FindNext $1 $2
    Goto loop
  done:
  FindClose $1

  BgImage::Destroy
  Call Launch
SectionEnd
