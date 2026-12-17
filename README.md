# canOpen

Лёгкий просмотрщик для Windows: 3D-модели, видео, звук, картинки, PDF, docx, таблицы, текст и архивы.
Открыл файл, листаешь всю папку.

Запуск: `dist\canOpen.exe`. Файл или папку можно перетащить в окно, на exe или открыть через привязку.

| Клавиша | Что делает |
|---|---|
| ← → | листать папку |
| Enter | папка превьюшками, ещё раз Enter открывает выбранное |
| Backspace | в папке: на уровень выше |
| 1 … 7 | в папке: всё, видео, аудио, картинки, 3D, документы, архивы. Стрелки листают только выбранное |
| V | папка превьюшками или списком с размерами и датами |
| Ctrl / Shift + клик, Shift+стрелки, Ctrl+A | выделить несколько файлов |
| Ctrl+C | скопировать файлы, чтобы вставить в проводнике; можно и просто тащить мышью наружу |
| Мышь | крутить модель (правая кнопка двигает), двигать картинку, колесо приближает |
| R / W | модель крутится сама / каркас |
| T | модель с текстурами или серая, без них (галочка «Текстуры» вверху) |
| 0 / 1 | вписать в окно / 100% |
| Пробел | пауза |
| Shift+← → | перемотка на 5 секунд |
| ↑ ↓ / M | громкость / без звука (у картинок ↑ ↓ меняют масштаб) |
| F | на весь экран |
| E | показать файл в проводнике |
| Esc | назад / закрыть |

## Язык и тема

Интерфейс на 12 языках: английский, немецкий, французский, испанский, итальянский, португальский, нидерландский,
польский, чешский, шведский, украинский и русский. По умолчанию язык берётся из Windows, тема (светлая или тёмная)
тоже следует за Windows. Поменять: кнопка настроек в папке или списки внизу стартового экрана.

Строки в коде русские: `t('…')` в JS и `L.T("…")` в C#. Переводы лежат в `web/locales/<язык>.json`,
ключ — русский текст; чего нет в словаре, показывается по-английски, а затем по-русски.

## Форматы

| Группа | Расширения |
|---|---|
| 3D | glb gltf fbx obj stl ply dae 3mf usdz |
| Видео | mp4 m4v mov webm mkv ogv avi wmv flv f4v mpg mpeg mpe m2v 3gp 3g2 mts m2ts m2t vob asf divx ogm mxf rm rmvb dv amv wtv y4m |
| Аудио | mp3 wav flac ogg oga opus m4a m4b aac weba wma aif aiff aifc mka mp2 ac3 eac3 dts amr ape wv tta au caf mpc w64 |
| Картинки | png apng jpg jpeg jpe jfif gif webp avif bmp dib ico cur svg |
| Картинки через ImageMagick | tif tiff heic heif hif psd psb tga exr hdr dds jxl jp2 j2k jpf jpx pcx pnm ppm pgm pbm pam pfm xcf ora qoi sgi xpm xbm wbmp ras cin dpx fits fts pict pct icb vda vst jng mng jxr wdp |
| RAW с камер | dng cr2 cr3 crw nef nrw arw sr2 srf orf rw2 rwl raf pef srw 3fr dcr erf iiq k25 kdc mef mos mrw x3f |
| Документы | pdf docx docm dotx |
| Таблицы | xlsx xlsm xlsb xls ods csv tsv |
| Текст | txt md markdown log json jsonl json5 xml yml yaml toml ini cfg conf env properties srt vtt ass lrc nfo diy tex rst |
| Код (только просмотр, к файлам не привязывается) | html htm css scss less js mjs cjs jsx ts tsx vue svelte py rb php java kt kts c h cc cpp hpp cs csproj sln go rs swift m lua pl r sql sh bash bat cmd ps1 psm1 reg gradle cmake glsl vert frag hlsl wgsl shader diff patch gitignore gitattributes editorconfig; файлы README, LICENSE, COPYING, CHANGELOG, AUTHORS, NOTICE, Makefile, Dockerfile |
| Архивы | zip rar 7z tar cbz cbr cb7 gz tgz bz2 tbz2 xz txz |

Список в коде: `src/Media.cs`. То, что Chromium не играет сам (avi, wmv, wma и подобное),
перекодируется на лету через `ffmpeg.exe` из PATH или из папки программы.

Архивы (zip, rar, 7z, tar, gz и другие) открываются как папка. Показываемые файлы распаковываются во временную папку
(до 4 ГБ), остальные только перечислены и достаются при копировании. Архивы с паролем не открываются.
Не поддерживаются pptx, ppt и старый doc.

## Привязка к файлам

При первом запуске программа спрашивает, какие файлы открывать двойным кликом (по умолчанию все). Потом это меняется
кнопкой ⚙ в папке. Типы, которые больше ничем не открываются, программа забирает сама. Те, что уже открывает другая
программа, Windows разрешает переключить только пользователю. Чтобы не щёлкать их по одному, есть «Закрепить разом»:
программа один раз просит права администратора и записывает политику Windows (`DefaultAssociationsConfiguration`,
файл `C:\ProgramData\CanOpen\associations.xml`). Windows применяет её при входе в систему, так что сработает после
выхода и нового входа, и дальше держит отмеченные группы за программой. Снять: убрать галочки и применить.

Из командной строки: `canOpen.exe --register [.jpg .mp4 …]` (без списка все типы), `--unregister`.
Пишется только в реестр пользователя, права администратора не нужны. Если папку перенесли, привязка
поправится сама при следующем запуске.

## Сборка

`build.ps1`, нужны Node.js и .NET SDK. Внутри: C# (.NET Framework 4.8) + WebView2, three.js, pdf.js, docx-preview, SheetJS, Magick.NET, SharpCompress.
Кэш и настройки лежат в `%LOCALAPPDATA%\canOpen`.
