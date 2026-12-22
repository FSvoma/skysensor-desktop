# SkySensor Desktop

**SkySensor Desktop** sjednocuje nástroje **Companion Tools** a **Firmware Builder** do jedné desktopové aplikace pro Windows.

- **Aktuální verze:** `0.1.0-alpha.1`
- **Nejnovější vydání:** [GitHub Releases](https://github.com/FSvoma/skysensor-desktop/releases/latest)

## Hlavní funkce
- **Firmware Builder** — katalog 49 desek (včetně **M5Stamp C3** a **M5Stamp S3**), 84 senzorů a 8 transportů včetně **`gateway_ap`** (připojení ESP32 STA ke skrytému SSID M5Stampu).
- **Hidden SSID & BSSID/kanál podpora** — směrovaný probe scan (`esp_wifi_scan_start`), fallback na full-channel scan a exponenciální backoff při výpadku Wi-Fi.
- **Import firmware manifestu (`.json`)** — bezpečné načtení konfigurace z Dashboardu přes `firmware:manifest:import` s automatickým odstraněním zakázaných tajemství.
- **Oddělení tajných údajů** — generovaný `include/skysensor_config.h` neobsahuje hesla ani HMAC klíče; citlivé údaje se zapisují pouze do ignorovaného `include/skysensor_credentials.h`.
- **Companion Tools** — zálohy, redakce diagnostiky, ověřování licencí a zabezpečené aktualizace.

## Architektura
```text
ESP32 modul (STA) --[HTTP POST /data + HMAC-SHA256]--> M5Stamp Gateway (Hidden AP)
                                                              |
                                                       UART (/dev/serial0, 9600)
                                                              |
                                                    Raspberry Pi Bridge / Dashboard
                                                              |
SkySensor Desktop <---[secret-free JSON manifest]-------------+
```

*Desktop slouží ke konfiguraci, generování firmware a správě stanice. K přístupovému bodu M5Stampu se připojují externí ESP32 moduly jako Wi-Fi STA klienti, nikoliv Desktop.*

## Požadavky a instalace (Windows)
- **OS:** Windows 10/11 (64-bit)
- **Build nástroj pro firmware:** PlatformIO (lze detekovat/instalovat přímo z aplikace)
- **Instalace:**
  1. Stáhněte `SkySensor Desktop Setup 0.1.0-alpha.1.exe` ze stránky Releases.
  2. Spusťte instalátor a postupujte podle pokynů (per-user instalace bez nutnosti oprávnění správce).
  3. Pro připojení ke SkySensoru zadejte HTTPS endpoint své stanice a vlastní token (výchozí ukázková adresa je `https://skysensor.me`).

> **Poznámka k podpisu:** Alpha sestavení není digitálně podepsáno EV certifikátem, proto může Windows SmartScreen zobrazit upozornění při prvním spuštění.

## Stav ověření
- **Automaticky ověřeno:** Desktop unit testy (`63` CS/EN klíčů, `34` IPC kanálů, manifest import, `VERIFY_ASAR_OK`), mock testy UART synchronizace (`GW_AP_GET`/`GW_AP_SET`/`GW_AP_STATE`, `clear_pass`, HMAC-SHA256, anti-replay), PlatformIO kompilace pro **M5Stamp C3** i **M5Stamp S3**.
- **Vyžaduje fyzické ověření:** Reálná integrace **Raspberry Pi (`/dev/serial0`) ↔ M5Stamp Gateway ↔ externí ESP32 STA modul** (připojení ke skrytému SSID, živý zápis/mazání NVS a opětovné připojení po výpadku napájení).

## Vývoj
```bash
npm install
npm test
npm run dist:win
```
