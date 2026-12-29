# EGV Staff
Attendance, leave and pay app for the restaurant. A static web app: this repo holds only the code.
Staff names, wages and keys are never stored here. They live on the user's phone (encrypted with a PIN) and in a private Google Sheet.

After changing any file, raise `VERSION` in `sw.js`.
Excel export uses [ExcelJS](https://github.com/exceljs/exceljs) (MIT licence).
