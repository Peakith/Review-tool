# Livegang: Studio Review op review.studiobrutaal.nl

Deze handleiding zet Studio Review op een eigen server (VPS), bereikbaar via
**https://review.studiobrutaal.nl**. De website **www.studiobrutaal.nl** en jullie e-mail blijven werken
zoals nu: je voegt alleen één DNS-record toe.

Reken op ongeveer een uur, waarvan een deel wachten. Je hebt nodig:
- de Terminal op je Mac (Programma's › Hulpprogramma's › Terminal);
- je inlog bij Mijndomein;
- een betaalmiddel voor de server.

> **Wat is getest en wat niet.** Getest in een Linux-testomgeving:
> - het Docker-image (Ubuntu 24.04, Node 22 en ffmpeg 6.1) bouwt en start;
> - de app achter Caddy met HTTPS: account aanmaken, video uploaden, afspeelversies maken, klantlink openen en afspelen in een browser, en het origineel blijft dicht;
> - het installatiescript: eerste installatie, nog een keer draaien (bijwerken; de gegevens blijven staan) en de foutmeldingen bij een verkeerd DNS-record.
>
> **Niet getest:**
> - een echte Hetzner-server;
> - een echt Let's Encrypt-certificaat (in de test was het een lokaal certificaat);
> - Mijndomein;
> - de Terminal-stappen op een Mac.
>
> Loopt iets anders dan hieronder: stop, en stuur de melding door.

---

## Stap 1. Server huren bij Hetzner (± 10 minuten)

Hetzner is een Duitse aanbieder met datacenters in de EU. Je kunt ook een andere aanbieder met een
gewone Ubuntu 24.04-server nemen; de stappen vanaf stap 3 blijven dan gelijk.

1. Maak een account op **hetzner.com** (Cloud). Hetzner vraagt soms om een identiteitscontrole; dat kan
   even duren.
2. Ga naar **Cloud Console › New project** (bijv. "Studio Review") › **Add Server**:
   - **Location:** Nuremberg of Falkenstein (Duitsland).
   - **Image:** Ubuntu **24.04**.
   - **Type:** *Shared vCPU, x86*, met minimaal **4 vCPU, 8 GB RAM en 160 GB schijf**.
     Video's nemen veel ruimte in: een 4K-film met afspeelversies is al snel een paar GB. Een grotere
     schijf kan later via een extra *Volume*.
   - **Networking:** Public IPv4 aan.
   - **SSH key:** mag leeg blijven; je krijgt dan een wachtwoord per e-mail.
   - **Backups:** **aanvinken**. Dan maakt Hetzner elke dag een kopie van de hele server, ongeveer 20%
     van de serverprijs extra.
   - **Name:** `studio-review`.
3. Klik **Create & Buy now**. Noteer het **IPv4-adres** van de server, bijv. `95.217.12.34`.

**Kosten:** bij deze grootte reken op ongeveer €15–25 per maand inclusief back-ups. Controleer de actuele
prijs op hetzner.com; die kon ik niet nakijken.

## Stap 2. Even wachten

Wacht een paar minuten tot de server de status *Running* heeft. Het rootwachtwoord staat in de e-mail van
Hetzner.

## Stap 3. DNS-record bij Mijndomein (± 5 minuten, daarna wachten)

1. Log in bij **mijndomein.nl** › **Mijn domeinen** › **studiobrutaal.nl** › **DNS-instellingen**
   (kan ook *DNS beheren* heten).
2. Klik **Record toevoegen** en vul in:

   | Type | Naam / host | Waarde / inhoud | TTL |
   |---|---|---|---|
   | **A** | `review` | het IPv4-adres van de server | standaard (bijv. 3600) |

3. Opslaan. **Laat alle andere records staan**: die zijn voor je website en mail.
4. Controleer in de Terminal op je Mac (pas na 10 minuten tot een paar uur zichtbaar):
   ```bash
   host review.studiobrutaal.nl
   ```
   Klaar als er `has address <jouw IP>` staat.

## Stap 4. De app naar de server kopiëren

Zet de nieuwste ZIP (bijv. `Review-tool-0.17.0.zip`) in je map Downloads. In de Terminal op je Mac
(vervang het IP-adres):
```bash
scp ~/Downloads/Review-tool-0.17.0.zip root@95.217.12.34:/root/
```
- De eerste keer vraagt de Terminal of je de server vertrouwt: typ `yes`.
- Daarna het rootwachtwoord uit de mail. Bij typen verschijnt niets op het scherm; dat is normaal.

## Stap 5. Installeren (± 10 minuten)

Log in op de server:
```bash
ssh root@95.217.12.34
```
Vraagt de server om een nieuw wachtwoord, kies dan een sterk wachtwoord en bewaar het goed.

Plak daarna deze regels (één blok):
```bash
apt-get update && apt-get install -y unzip
unzip -o Review-tool-0.17.0.zip
bash Review-tool-0.17.0/deploy/installeer.sh review.studiobrutaal.nl
```
Het script doet het volgende:
- het controleert of review.studiobrutaal.nl naar deze server wijst;
- het installeert Docker;
- het zet de firewall (alleen SSH, http en https open);
- het bouwt de app en vraagt automatisch een HTTPS-certificaat aan.

Aan het eind staat:
```
Studio Review draait op https://review.studiobrutaal.nl
 Maak nu het eerste (beheerders)account aan via deze link:
   https://review.studiobrutaal.nl/?setup=...
```

## Stap 6. Eerste account

Open die link in je browser en vul je naam, e-mailadres en wachtwoord in. Dit wordt het beheerdersaccount.
De link werkt maar één keer.

Controleer daarna: https://review.studiobrutaal.nl/api/health moet `"status":"ok"` tonen, met `ffmpeg` en
`ffprobe` op `ok`.

## Stap 7. Mensen toevoegen (freelancers, collega's)

Ga in de app naar **Instellingen › Team & rechten › Account toevoegen**. Vul naam, e-mail, rol en een
tijdelijk wachtwoord in en geef het wachtwoord zelf door (er is nog geen uitnodigingsmail). Koppel de
persoon daarna aan een project via de knop **Personen** op dat project.

| Wie | Kies | Mag |
|---|---|---|
| Freelancer die alleen meekijkt | rol **Freelancer**, project koppelen, eventueel einddatum | alleen de gekoppelde projecten bekijken en de verstuurde klantfeedback lezen |
| Freelancer/editor die ook uploadt en reageert | **Teamlid**, per project rol **Editor** | uploaden en reageren, alleen in de gekoppelde projecten |
| Collega | **Teamlid** of **Beheerder** | zie docs/ROLLEN.md |

## Stap 8. Testen voordat klanten het krijgen

Doorloop ACCEPTATIETEST.md: vooral uploaden, delen, een reviewlink in **Safari op Mac en iPhone**,
reageren, goedkeuren en opleveren. Pas daarna echte klantlinks versturen.

---

## Later bijwerken naar een nieuwe versie

Kopieer de nieuwe ZIP (zoals in stap 4), log in met `ssh` en draai:
```bash
unzip -o Review-tool-0.18.0.zip
bash Review-tool-0.18.0/deploy/installeer.sh
```
- Instellingen staan in `/etc/studio-review/review.env`.
- Video's, database en back-ups staan in Docker-volumes. Die blijven bij bijwerken staan.
- Klantlinks blijven werken.

## Handig om te weten

- **Je Mac-versie** blijft los bestaan; projecten worden niet automatisch overgezet. Wil je bestaande
  projecten meenemen? Dat kan met een back-up van de Mac en `herstel` op de server; vraag om een stappenplan.
- **Meldingen bekijken bij problemen** (op de server):
  `docker compose -p studio-review -f /root/Review-tool-0.17.0/deploy/compose.yaml logs --tail 50`
- **Back-ups:**
  - de app maakt zelf back-ups in een eigen volume op de server;
  - Hetzner-back-ups (stap 1) bewaren de hele server;
  - voor een kopie buiten Hetzner is een extra stap nodig.
- **E-mail** (meldingen aan klanten, herinnering na 24 uur): vul later de `SMTP_`-regels in
  `/etc/studio-review/review.env` in en draai het installatiescript opnieuw.
- **Afgeschermde testmodus**: met `CADDYFILE=Caddyfile.afgeschermd` en een wachtwoordhash in
  `review.env` moet iedereen eerst één gedeeld wachtwoord invullen (zie `deploy/voorbeeld.env`).
