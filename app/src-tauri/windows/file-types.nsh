; Offers SyncReader for book files. A kind of file that already has a program keeps it: SyncReader then
; only appears under "Open with". Tauri's own setting for this would take PDF and TXT over.

!ifndef CLASSES
  !define CLASSES "Software\Classes"
!endif
!define BOOK "SyncReader.Book"

!macro OFFER EXTENSION
  WriteRegStr SHCTX "${CLASSES}\.${EXTENSION}\OpenWithProgids" "${BOOK}" ""
!macroend

!macro OPEN EXTENSION
  !insertmacro OFFER ${EXTENSION}
  ReadRegStr $R9 HKCR ".${EXTENSION}" ""
  ${If} $R9 == ""
    WriteRegStr SHCTX "${CLASSES}\.${EXTENSION}" "" "${BOOK}"
  ${EndIf}
!macroend

!macro FORGET EXTENSION
  DeleteRegValue SHCTX "${CLASSES}\.${EXTENSION}\OpenWithProgids" "${BOOK}"
  DeleteRegKey /ifempty SHCTX "${CLASSES}\.${EXTENSION}\OpenWithProgids"
  ReadRegStr $R9 SHCTX "${CLASSES}\.${EXTENSION}" ""
  ${If} $R9 == "${BOOK}"
    DeleteRegValue SHCTX "${CLASSES}\.${EXTENSION}" ""
  ${EndIf}
  DeleteRegKey /ifempty SHCTX "${CLASSES}\.${EXTENSION}"
!macroend

; Tells Explorer to look again.
!macro TELL_EXPLORER
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${CLASSES}\${BOOK}" "" "Book"
  WriteRegStr SHCTX "${CLASSES}\${BOOK}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "${CLASSES}\${BOOK}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  !insertmacro OPEN fb2
  !insertmacro OPEN fbz
  !insertmacro OPEN epub
  !insertmacro OPEN mobi
  !insertmacro OPEN azw
  !insertmacro OPEN azw3
  !insertmacro OPEN cbz
  !insertmacro OFFER pdf
  !insertmacro OFFER txt
  !insertmacro TELL_EXPLORER
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey SHCTX "${CLASSES}\${BOOK}"
  !insertmacro FORGET fb2
  !insertmacro FORGET fbz
  !insertmacro FORGET epub
  !insertmacro FORGET mobi
  !insertmacro FORGET azw
  !insertmacro FORGET azw3
  !insertmacro FORGET cbz
  !insertmacro FORGET pdf
  !insertmacro FORGET txt
  !insertmacro TELL_EXPLORER
!macroend
