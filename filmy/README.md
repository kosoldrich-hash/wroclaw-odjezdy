# Nové filmy na streamu (Scriptable)

Aplikace a widget pro [Scriptable](https://scriptable.app) na iOS. Ukazuje nové filmy na streamovacích
službách v Česku 🇨🇿 a Polsku 🇵🇱 a navíc na Criterion Channel 🇺🇸, seskupené podle služby, po týdnech.
Data jsou z JustWatch, žádný API klíč není potřeba.

## Instalace
1. Otevři [Nove-filmy-na-streamu.js](https://raw.githubusercontent.com/kosoldrich-hash/wroclaw-odjezdy/main/filmy/Nove-filmy-na-streamu.js) v Safari, označ celý text a zkopíruj ho.
2. Ve Scriptable vytvoř nový skript (+), vlož text a pojmenuj ho třeba „Nové filmy“.
3. Spusť ho. Pro widget přidej na plochu widget Scriptable a vyber tento skript.
   Parametr widgetu (volitelně): `CZ`, `PL`, `CRC` nebo název služby, např. `Netflix`.

## Aktualizace
Skript si sám kontroluje novou verzi v tomto repozitáři (při spuštění aplikace a ve widgetu max. jednou za 6 h).
Pro vydání nové verze stačí nahrát soubor sem a zvýšit `VERSION` na začátku souboru.
