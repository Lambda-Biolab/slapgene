Unicode true
!include "MUI2.nsh"

!ifndef VERSION
  !define VERSION "0.1.0"
!endif
!ifndef ARTIFACT
  !error "ARTIFACT must point at the packaged SlapGene-win32-x64 directory"
!endif
!ifndef OUTFILE
  !error "OUTFILE must be the installer output path"
!endif

Name "SlapGene"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\SlapGene"
InstallDirRegKey HKCU "Software\SlapGene" "InstallDir"
RequestExecutionLevel user

!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "SlapGene" SecMain
  SetOutPath "$INSTDIR"
  File /r "${ARTIFACT}\*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateDirectory "$SMPROGRAMS\SlapGene"
  CreateShortcut "$SMPROGRAMS\SlapGene\SlapGene.lnk" "$INSTDIR\slapgene.exe"
  CreateShortcut "$DESKTOP\SlapGene.lnk" "$INSTDIR\slapgene.exe"

  WriteRegStr HKCU "Software\SlapGene" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene" "DisplayName" "SlapGene"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene" "Publisher" "Lambda Biolab"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene" "NoRepair" 1

  ; Per-user associations: .sdna becomes default only when unset; other
  ; supported formats are added to Open With without changing user defaults.
  ExecWait 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\register-sdna.ps1"' $0
SectionEnd

Section "Uninstall"
  ExecWait 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\unregister-sdna.ps1"' $0
  Delete "$DESKTOP\SlapGene.lnk"
  RMDir /r "$SMPROGRAMS\SlapGene"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\SlapGene"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SlapGene"
SectionEnd
