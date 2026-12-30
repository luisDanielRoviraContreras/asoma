; La app se llamaba Videollamadas. Al instalar Asoma se quita la de antes: si no, quedarían las dos abiertas a la vez.
; Los datos no se tocan: compañeros, foto y ajustes van con el identificador, que es el mismo.
!define OLD_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Videollamadas"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $1
  ReadRegStr $0 HKCU "${OLD_KEY}" "InstallLocation"
  ${If} $0 != ""
    ; Viene entre comillas, y el desinstalador quiere la carpeta sin ellas.
    StrCpy $1 $0 1
    ${If} $1 == '"'
      StrCpy $0 $0 -1 1
    ${EndIf}
    ${If} ${FileExists} "$0\uninstall.exe"
      ReadRegStr $1 HKCU "${RUN_KEY}" "Videollamadas"
      ExecWait '"$0\uninstall.exe" /S _?=$0'
      ${IfNot} ${FileExists} "$0\videollamadas.exe"
        Delete "$0\uninstall.exe"
        RMDir "$0"
      ${EndIf}
      ; Si se abría al encender el ordenador, que siga.
      ${If} $1 != ""
        WriteRegStr HKCU "${RUN_KEY}" "Asoma" '"$INSTDIR\${MAINBINARYNAME}.exe" --escondida'
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend
