# Gerga Cuts

Crno-beli sajt frizerskog salona sa zakazivanjem termina. Klijent bira uslugu, datum i slobodan termin, unosi ime i telefon i dobija broj rezervacije na ekranu.

## Lokalno pokretanje

Potreban je Node.js 22.13 ili noviji. Pokreni iz foldera projekta.

```powershell
node server.js
```

Sajt se otvara na [http://127.0.0.1:3000/](http://127.0.0.1:3000/).

## Demo na GitHub Pages

Statički demo je u korenskom `index.html` i koristi slike, fontove i animacije iz `public/`. Na GitHubu je izvor objave grana `main`, folder `/(root)`. Demo prikazuje izgled sajta, usluge, kontakt i mapu. Zakazivanje i vlasnička prijava koriste lokalni Node.js server.

## Pregled rezervacija

Na Windowsu dvaput klikni na `Raspored termina.cmd` u folderu projekta. Prečica otvara [stranicu za vlasnika](http://127.0.0.1:3000/vlasnik), gde se prijavljuješ korisničkim imenom i lozinkom. Ako lokalni server miruje, prečica ga pokreće. Koristi instalirani Node.js ili Node.js iz Codex okruženja.

Na novoj instalaciji ili pri promeni podataka za prijavu pokreni u PowerShell-u:

```powershell
$env:OWNER_USERNAME = Read-Host 'Korisničko ime vlasnika'
$ownerSecret = Read-Host 'Lozinka vlasnika' -AsSecureString
$env:OWNER_PASSWORD = [System.Net.NetworkCredential]::new('', $ownerSecret).Password
try {
    node server.js --set-owner-credentials
} finally {
    Remove-Item -LiteralPath Env:OWNER_USERNAME, Env:OWNER_PASSWORD
}
```

Lozinka se čuva kao slani heš u lokalnoj SQLite bazi. Podešavanje naloga odjavljuje postojeće vlasničke sesije.

Na stranici možeš da vidiš današnje termine, predstojeće termine ili termine za jedan datum. Prijava traje do osam sati. Na zajedničkom računaru klikni na **Odjava** kad završiš. Podaci o klijentima dostupni su samo u prijavljenoj sesiji.

U podešavanjima rasporeda možeš da označiš datum kao neradan, promeniš sate za jedan dan ili postaviš trajanje termina na 15, 30, 45 ili 60 minuta. Trajanje može da važi za sve nove rezervacije ili samo za izabrani datum. Promene utiču na nova zakazivanja. Ako je termin već rezervisan, ostaje u rasporedu dok ga ne otkažeš.

Za otkazivanje izaberi termin u rasporedu i potvrdi akciju. Oslobođeno vreme se odmah vraća u ponudu ako salon tada radi. Klijente o otkazivanju obaveštavaš ručno.

Za pregled iz terminala pokreni:

```powershell
node server.js --bookings
```

Komanda prikazuje predstojeće termine i kontakt podatke u terminalu. Server čuva rezervacije u fajlu `data/bookings.sqlite` i sprečava preklapanja. Host, port i putanja do baze mogu da se promene preko promenljivih okruženja `HOST`, `PORT` i `DATABASE_PATH`.

Za prikaz su postavljeni primeri usluga, cena i radnog vremena. Cenovnik je u `public/index.html`, a početno trajanje usluga i osnovno radno vreme u `server.js`. Izmene sačuvane u vlasničkom panelu čuvaju se u SQLite bazi. Termini se računaju prema vremenskoj zoni Beograda.

Javni kontakt salona i mapa nalaze se u podnožju `public/index.html`.

Licencirani fontovi učitavaju se lokalno iz foldera `public`.
