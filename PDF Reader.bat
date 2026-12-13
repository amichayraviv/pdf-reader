@echo off
rem מפעיל את קורא ה-PDF. אפשר לגרור קובץ PDF על הקובץ הזה כדי לפתוח אותו ישירות.
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0" %1
