//! The words of the app's own menus, windows, dialogs and screens: English, and Turkish when the
//! language the person chose in the app is Turkish (the system's while the app's is not known
//! yet). The pages in `ui/` get them with `words` (`ui/words.js`); a test below holds every
//! sentence they and the code show to an entry here.

use std::sync::atomic::{AtomicU8, Ordering};

use serde_json::{Map, Value, json};

/// English, and its Turkish. A `{name}` is filled in after the lookup.
const TURKISH: &[(&str, &str)] = &[
    ("Settings…", "Ayarlar…"),
    ("Settings", "Ayarlar"),
    ("Change Server…", "Sunucuyu Değiştir…"),
    // The window's own screens (`ui/index.html`): choosing a server, the server on this computer.
    ("Server", "Sunucu"),
    ("Connect", "Bağlan"),
    (
        "Use the server on this computer",
        "Bu bilgisayardaki sunucuyu kullan",
    ),
    ("Connecting to {host}", "{host} adresine bağlanılıyor"),
    ("Can't reach {host}", "{host} adresine ulaşılamıyor"),
    ("Try again", "Yeniden dene"),
    ("Change server", "Sunucuyu değiştir"),
    ("Downloading {percent}%", "İndiriliyor %{percent}"),
    ("Preparing", "Hazırlanıyor"),
    ("Updating…", "Güncelleniyor…"),
    ("Starting", "Başlatılıyor"),
    // `server::parse_server`, and saving the choice (`main.rs`).
    (
        "Enter a server address, like https://dozo.example.com",
        "Bir sunucu adresi girin, örneğin https://dozo.example.com",
    ),
    (
        "The address must not contain a user name or password",
        "Adreste kullanıcı adı ya da parola olmamalı",
    ),
    (
        "Use https://. Plain http:// works only for a server on this computer",
        "https:// kullanın. Düz http:// yalnız bu bilgisayardaki bir sunucu için çalışır",
    ),
    (
        "The address must start with https://",
        "Adres https:// ile başlamalı",
    ),
    (
        "Could not save the choice: {error}",
        "Seçim kaydedilemedi: {error}",
    ),
    (
        "Could not save the address: {error}",
        "Adres kaydedilemedi: {error}",
    ),
    // `stack::Failure`.
    (
        "Another Dozo is already running the server on this computer.",
        "Bu bilgisayardaki sunucuyu zaten başka bir Dozo çalıştırıyor.",
    ),
    (
        "This computer needs libssl3 (OpenSSL 3).",
        "Bu bilgisayarda libssl3 (OpenSSL 3) gerekiyor.",
    ),
    (
        "Could not download the server. Check the connection.",
        "Sunucu indirilemedi. Bağlantıyı kontrol edin.",
    ),
    (
        "Port {port} on this computer is in use by another program.",
        "Bu bilgisayardaki {port} numaralı bağlantı noktasını başka bir program kullanıyor.",
    ),
    (
        "The server can't run on this computer yet.",
        "Sunucu henüz bu bilgisayarda çalışamıyor.",
    ),
    (
        "The server on this computer did not start.",
        "Bu bilgisayardaki sunucu başlamadı.",
    ),
    (
        "There is not enough free space on this computer.",
        "Bu bilgisayarda yeterli boş alan yok.",
    ),
    (
        "The update did not start, so the server is back as it was.",
        "Güncelleme başlamadı; sunucu eski hâline döndü.",
    ),
    ("Reload", "Yeniden Yükle"),
    ("Actual Size", "Gerçek Boyut"),
    ("Zoom In", "Yakınlaştır"),
    ("Zoom Out", "Uzaklaştır"),
    ("Connect Phone…", "Telefonu Bağla…"),
    // The Connect Phone window (`ui/phone.html`).
    ("Connect Phone", "Telefonu Bağla"),
    ("Pairing code", "Eşleme kodu"),
    ("Signs in as {account}", "{account} olarak giriş yapar"),
    ("Expires in {time}", "Kalan süre: {time}"),
    ("Connect this phone?", "Bu telefon bağlansın mı?"),
    ("Code on the phone", "Telefondaki kod"),
    ("Reject", "Reddet"),
    ("This code expired.", "Bu kodun süresi doldu."),
    ("New code", "Yeni kod"),
    (
        "Sign in on this computer first.",
        "Önce bu bilgisayarda giriş yapın.",
    ),
    ("Could not get a code.", "Kod alınamadı."),
    ("Phone paired {date}", "{date} tarihinde eşlenen telefon"),
    ("Back Up…", "Yedekle…"),
    ("Restore…", "Geri Yükle…"),
    ("Reset Password…", "Parolayı Sıfırla…"),
    // The Back Up, Restore and Reset Password window (`ui/backup.html`, `src/backup.rs`).
    ("Back Up", "Yedekle"),
    ("Restore", "Geri Yükle"),
    ("Reset Password", "Parolayı Sıfırla"),
    ("Password", "Parola"),
    ("Password again", "Parola (yeniden)"),
    ("New password", "Yeni parola"),
    ("New password again", "Yeni parola (yeniden)"),
    (
        "Nobody can recover a lost password.",
        "Unutulan parolayı kimse kurtaramaz.",
    ),
    ("Choose Backup…", "Yedek Seç…"),
    ("Dozo backup", "Dozo yedeği"),
    (
        "This replaces the data on this computer.",
        "Bu bilgisayardaki verilerin yerini alır.",
    ),
    ("The passwords differ.", "Parolalar aynı değil."),
    (
        "Use at least {count} characters.",
        "En az {count} karakter kullanın.",
    ),
    ("Backing up…", "Yedekleniyor…"),
    ("Backed up.", "Yedeklendi."),
    ("Restoring…", "Geri yükleniyor…"),
    ("Restored.", "Geri yüklendi."),
    ("Resetting…", "Sıfırlanıyor…"),
    ("Password reset.", "Parola sıfırlandı."),
    (
        "Another backup or restore is under way.",
        "Başka bir yedekleme ya da geri yükleme sürüyor.",
    ),
    ("Update the server first.", "Önce sunucuyu güncelleyin."),
    ("Choose a backup first.", "Önce bir yedek seçin."),
    (
        "{reason} Nothing changed.",
        "{reason} Hiçbir şey değişmedi.",
    ),
    (
        "The restored server did not start, so the data is back as it was.",
        "Geri yüklenen sunucu başlamadı; veriler eski hâline döndü.",
    ),
    // `stack_backup::Refusal`.
    (
        "This password does not open the backup.",
        "Bu parola yedeği açmıyor.",
    ),
    (
        "This file is not a Dozo backup, or it is damaged.",
        "Bu dosya bir Dozo yedeği değil ya da bozuk.",
    ),
    (
        "This backup is from a newer Dozo. Update the app first.",
        "Bu yedek daha yeni bir Dozo'dan. Önce uygulamayı güncelleyin.",
    ),
    (
        "There is nothing to back up yet.",
        "Henüz yedeklenecek bir şey yok.",
    ),
    (
        "This computer signs in with your Dozo account, so it has no password here.",
        "Bu bilgisayar Dozo hesabınızla giriş yapıyor; burada parolası yok.",
    ),
    (
        "It did not work. The details are in the log.",
        "İşlem tamamlanamadı. Ayrıntılar günlükte.",
    ),
    ("Save Diagnostics…", "Tanılamayı Kaydet…"),
    (
        "Could not save the diagnostics. The details are in the log.",
        "Tanılama kaydedilemedi. Ayrıntılar günlükte.",
    ),
    // `local_delete.rs`.
    ("Delete Local Server Data…", "Yerel Sunucu Verilerini Sil…"),
    (
        "Delete the server on this computer and everything on it ({size})? Its chats are gone for good. Backups you saved stay.",
        "Bu bilgisayardaki sunucu ve üzerindeki her şey ({size}) silinsin mi? Sohbetleri kalıcı olarak silinir. Kaydettiğiniz yedekler kalır.",
    ),
    ("Delete", "Sil"),
    ("There is nothing to delete.", "Silinecek bir şey yok."),
    (
        "Another Dozo is using the server on this computer. Nothing was deleted.",
        "Bu bilgisayardaki sunucuyu başka bir Dozo kullanıyor. Hiçbir şey silinmedi.",
    ),
    (
        "Some of it could not be deleted: {parts}. It is in {folder}",
        "Bir kısmı silinemedi: {parts}. Bulunduğu yer: {folder}",
    ),
    ("the database", "veritabanı"),
    ("the server's files", "sunucunun dosyaları"),
    ("the installed server", "kurulu sunucu"),
    ("earlier copies", "önceki kopyalar"),
    ("other files", "diğer dosyalar"),
    ("Open at Login", "Açılışta Aç"),
    ("Keep Running in Background", "Arka Planda Çalış"),
    // `talk::LABEL` on macOS, and on Windows and Linux.
    ("Push to Talk (⇧⌘Space)", "Bas ve Konuş (⇧⌘Space)"),
    (
        "Push to Talk (Ctrl+Shift+Space)",
        "Bas ve Konuş (Ctrl+Shift+Space)",
    ),
    (
        "This desktop does not let apps use a shortcut while another app is in front, so Push to Talk stays off.",
        "Bu masaüstü, başka bir uygulama öndeyken kısayol kullanılmasına izin vermiyor; Bas ve Konuş kapalı kalıyor.",
    ),
    (
        "{keys} is already used by another app, so Push to Talk stays off.",
        "{keys} başka bir uygulamada kullanılıyor; Bas ve Konuş kapalı kalıyor.",
    ),
    ("Licenses", "Lisanslar"),
    ("Version", "Sürüm"),
    ("Quit", "Çık"),
    ("Open Dozo", "Dozo'yu Aç"),
    ("Quit Dozo", "Dozo'dan Çık"),
    ("Edit", "Düzen"),
    ("View", "Görünüm"),
    ("Window", "Pencere"),
    ("About Dozo", "Dozo Hakkında"),
    ("Services", "Servisler"),
    ("Hide Dozo", "Dozo'yu Gizle"),
    ("Hide Others", "Diğerlerini Gizle"),
    ("Show All", "Tümünü Göster"),
    ("Undo", "Geri Al"),
    ("Redo", "Yinele"),
    ("Cut", "Kes"),
    ("Copy", "Kopyala"),
    ("Paste", "Yapıştır"),
    ("Select All", "Tümünü Seç"),
    ("Minimize", "Küçült"),
    ("Zoom", "Büyüt"),
    ("Toggle Full Screen", "Tam Ekran"),
    ("Close Window", "Pencereyi Kapat"),
    ("Password Manager", "Parola Yöneticisi"),
    (
        "Fill your {title} login on {origin}?",
        "{origin} sitesinde {title} girişiniz doldurulsun mu?",
    ),
    ("Allow", "İzin Ver"),
    ("Cancel", "İptal"),
    // A sign-in in a bot's browser (`browser_signin.rs`).
    (
        "Sign in to {site} in the bot's browser window, then choose Done. Until you choose, for up to 15 minutes, the bot sees nothing there.",
        "Botun tarayıcı penceresinde {site} sitesine giriş yapın, sonra Bitti'yi seçin. Siz seçene kadar, en fazla 15 dakika, bot orada hiçbir şey görmez.",
    ),
    (
        "Any programs the bots had started on this computer were closed.",
        "Botların bu bilgisayarda başlattığı programlar kapatıldı.",
    ),
    ("Done", "Bitti"),
    (
        "The sign-in to {site} ended without your answer: the bot has its browser again, and Done or Cancel there no longer does anything.",
        "{site} girişi yanıtınızı beklemeden bitti: tarayıcı yeniden botta; oradaki Bitti ya da İptal artık bir şey yapmaz.",
    ),
    ("Turn On", "Aç"),
    (
        "Use your password manager?",
        "Parola yöneticisi kullanılsın mı?",
    ),
    (
        "Bots can fill the logins you link in their own browser on this computer. Passwords are read here when needed and typed only into the site they belong to; the bot gets no picture of a page while a filled password is on it.",
        "Botlar, bağladığınız girişleri bu bilgisayardaki kendi tarayıcılarında doldurabilir. Parolalar gerektiğinde burada okunur ve yalnız ait oldukları siteye yazılır; doldurulmuş bir parola sayfadayken bot o sayfanın görüntüsünü almaz.",
    ),
    (
        "Works with {names}. Not found on this computer.",
        "{names} ile çalışır. Bu bilgisayarda bulunamadı.",
    ),
    ("Logins", "Girişler"),
    ("Link a login…", "Giriş Bağla…"),
    ("Remove", "Kaldır"),
    ("No logins found.", "Giriş bulunamadı."),
    ("Could not read your logins.", "Girişler okunamadı."),
    ("Could not link this login.", "Bu giriş bağlanamadı."),
    (
        "{host} asks to turn on “{label}”.",
        "{host}, “{label}” ayarını açmak istiyor.",
    ),
    (
        "{host} asks to turn off “{label}”.",
        "{host}, “{label}” ayarını kapatmak istiyor.",
    ),
    ("Turn Off", "Kapat"),
    (
        "{host} asks to run “{label}”.",
        "{host}, “{label}” işlemini başlatmak istiyor.",
    ),
];

/// The language the person chose in the app's own pages (what the web app reports through the
/// bridge, kept in the settings file): 0 not known yet, 1 Turkish, 2 any other.
static APP_LANGUAGE: AtomicU8 = AtomicU8::new(0);

/// The page's language as the app's words come in it, as the settings file keeps it: "tr" for
/// Turkish and "en" for any other language (the words of the others are English), none for what
/// is not a language tag (two or three letters, then an optional region). A page chooses between
/// these two only; nothing else it sends is ever kept.
pub fn language_code(tag: &str) -> Option<&'static str> {
    let primary = tag.split(['-', '_']).next()?;
    ((2..=3).contains(&primary.len()) && primary.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .then(|| {
            if primary.eq_ignore_ascii_case("tr") {
                "tr"
            } else {
                "en"
            }
        })
}

/// Notes the app's language; false when it was already that.
pub fn set_app_language(code: Option<&str>) -> bool {
    let value = match code {
        None => 0,
        Some("tr") => 1,
        Some(_) => 2,
    };
    APP_LANGUAGE.swap(value, Ordering::SeqCst) != value
}

/// Whether the words are Turkish: the app's language when it is known, else the system's.
pub fn turkish() -> bool {
    chooses_turkish(
        APP_LANGUAGE.load(Ordering::SeqCst),
        sys_locale::get_locale().as_deref(),
    )
}

fn chooses_turkish(app: u8, system: Option<&str>) -> bool {
    match app {
        1 => true,
        2 => false,
        _ => is_turkish(system),
    }
}

/// The words of the app's own pages (`ui/words.js`): their language, and each English sentence's
/// Turkish when that is it.
#[tauri::command]
pub fn words() -> Value {
    let turkish = turkish();
    let words: Map<String, Value> = TURKISH
        .iter()
        .filter(|_| turkish)
        .map(|(en, tr)| ((*en).to_owned(), (*tr).into()))
        .collect();
    json!({ "lang": tag(), "words": words })
}

/// `turkish()` as the language tag the words of other screens are asked in.
pub fn tag() -> &'static str {
    if turkish() { "tr" } else { "en" }
}

pub fn is_turkish(locale: Option<&str>) -> bool {
    locale.is_some_and(|locale| locale.to_ascii_lowercase().starts_with("tr"))
}

/// `english` in the system's language.
pub fn text(english: &'static str) -> &'static str {
    in_language(turkish(), english)
}

/// The system's own words for a standard item (the system names it in English), or ours in
/// Turkish. Only macOS has these items.
#[cfg(target_os = "macos")]
pub fn standard(english: &'static str) -> Option<&'static str> {
    turkish().then(|| in_language(true, english))
}

pub(crate) fn in_language(turkish: bool, english: &'static str) -> &'static str {
    TURKISH
        .iter()
        .find(|(en, _)| turkish && *en == english)
        .map_or(english, |(_, tr)| tr)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turkish_where_the_system_is_turkish_and_english_elsewhere() {
        assert!(is_turkish(Some("tr-TR")));
        assert!(is_turkish(Some("TR")));
        assert!(!is_turkish(Some("en-US")));
        assert!(!is_turkish(None));
        assert_eq!(in_language(true, "Back Up…"), "Yedekle…");
        assert_eq!(in_language(false, "Back Up…"), "Back Up…");
        // Words without a Turkish entry stay English.
        assert_eq!(in_language(true, "Dozo"), "Dozo");
        // A label kept elsewhere still has its Turkish.
        assert_ne!(in_language(true, crate::talk::LABEL), crate::talk::LABEL);
    }

    #[test]
    fn the_apps_language_wins_and_the_systems_is_the_fallback() {
        assert!(chooses_turkish(1, Some("en-US")));
        assert!(!chooses_turkish(2, Some("tr-TR")));
        assert!(chooses_turkish(0, Some("tr-TR")));
        assert!(!chooses_turkish(0, Some("en-US")));
        assert!(!chooses_turkish(0, None));
    }

    #[test]
    fn the_page_language_is_kept_as_its_primary_subtag() {
        assert_eq!(language_code("tr-TR"), Some("tr"));
        assert_eq!(language_code("EN_us"), Some("en"));
        // Only the languages the app's words come in are kept: any other is the English ones.
        assert_eq!(language_code("de"), Some("en"));
        assert_eq!(language_code("fil"), Some("en"));
        for bad in [
            "",
            "t",
            "tr1",
            "x".repeat(9).as_str(),
            "<script>",
            "tr\nserver=https://evil.test/",
            "en\n",
        ] {
            assert_eq!(language_code(bad), None, "{bad}");
        }
    }

    /// Files whose sentences are not looked up here: they carry their own Turkish (`device.rs`,
    /// `device_agent.rs`, `browser_clear.rs`, `update.rs`), go to a bot rather than the person
    /// (`browser.rs`, `device_run.rs`, `agent_bridge.rs`), or are tests.
    const NOT_LOOKED_UP: [&str; 11] = [
        "words.rs",
        "device.rs",
        "device_agent.rs",
        "browser_clear.rs",
        "update.rs",
        "browser.rs",
        "device_run.rs",
        "agent_bridge.rs",
        "browser_e2e.rs",
        "stack_e2e.rs",
        "device_agent_tests.rs",
    ];

    /// Shown, but not words: names, file names, keys, and what only a log reads.
    const NOT_WORDS: [&str; 9] = [
        "Dozo",
        "Android",
        "Escape",
        "Dozo {}.{EXTENSION}",
        "Dozo diagnostics {}.tar.gz",
        "Bearer {}",
        "Object.defineProperty(window, ",
        "Postgres was not ready after 60 s",
        "Application Support/versions",
    ];

    /// The string literals of a Rust or JavaScript source, with the text right before each, and
    /// without comments. Rust's raw strings are left out (the scripts the app injects).
    fn literals(source: &str, rust: bool) -> Vec<(String, String)> {
        let chars: Vec<char> = source.chars().collect();
        let mut found = Vec::new();
        let mut i = 0;
        while i < chars.len() {
            let rest: String = chars[i..chars.len().min(i + 3)].iter().collect();
            let after_word = i > 0 && (chars[i - 1].is_alphanumeric() || chars[i - 1] == '_');
            if rest.starts_with("//") {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
            } else if rest.starts_with("/*") {
                i += 2;
                while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                    i += 1;
                }
                i += 2;
            } else if rust
                && chars[i] == 'r'
                && !after_word
                && (rest == "r#\"" || rest.starts_with("r\""))
            {
                let hashes = chars[i + 1..].iter().take_while(|c| **c == '#').count();
                let end: String = std::iter::once('"')
                    .chain("#".repeat(hashes).chars())
                    .collect();
                let start = i + 2 + hashes;
                let tail: String = chars[start..].iter().collect();
                i = start
                    + tail
                        .find(&end)
                        .map_or(tail.len(), |at| tail[..at].chars().count() + end.len());
            } else if rust && chars[i] == '\'' {
                // A char literal, or a lifetime.
                i += match (chars.get(i + 1), chars.get(i + 2)) {
                    (Some('\\'), _) => {
                        3 + chars[i + 3..].iter().position(|c| *c == '\'').unwrap_or(0) + 1
                    }
                    (_, Some('\'')) => 3,
                    _ => 1,
                };
            } else if chars[i] == '"' || (!rust && (chars[i] == '\'' || chars[i] == '`')) {
                let quote = chars[i];
                let before: String = chars[i.saturating_sub(12)..i].iter().collect();
                let mut text = String::new();
                i += 1;
                while i < chars.len() && chars[i] != quote {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        i += 1;
                        if chars[i] == '\n' {
                            // A Rust line continuation: the next line's indent is not in it.
                            while i + 1 < chars.len() && chars[i + 1].is_whitespace() {
                                i += 1;
                            }
                        } else {
                            text.push(chars[i]);
                        }
                    } else {
                        text.push(chars[i]);
                    }
                    i += 1;
                }
                i += 1;
                found.push((before, text));
            } else {
                i += 1;
            }
        }
        found
    }

    /// The text and the labels of a page's elements.
    fn page_words(html: &str) -> Vec<String> {
        let mut found: Vec<String> = html
            .split('>')
            .filter_map(|part| part.split('<').next())
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
            .collect();
        for name in ["placeholder", "aria-label", "alt", "title"] {
            let attribute = format!(" {name}=\"");
            found.extend(
                html.split(&attribute)
                    .skip(1)
                    .filter_map(|part| part.split('"').next())
                    .map(str::to_owned),
            );
        }
        found
    }

    /// A sentence the person reads: it starts with a capital letter and a small one. In code,
    /// where single names abound, it has a space too.
    fn reads_as_words(text: &str, rust: bool) -> bool {
        let mut letters = text.chars();
        letters.next().is_some_and(char::is_uppercase)
            && letters.next().is_some_and(char::is_lowercase)
            && (!rust || text.contains(' '))
            && !NOT_WORDS.contains(&text)
    }

    fn files(folder: &str) -> Vec<(String, String)> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(folder);
        let mut files: Vec<(String, String)> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.is_file())
            .filter_map(|path| {
                let text = std::fs::read_to_string(&path).ok()?;
                Some((path.file_name()?.to_str()?.to_owned(), text))
            })
            .collect();
        files.sort();
        files
    }

    /// What the person may read, from the pages in `ui/` and the code, by file: every
    /// sentence-like literal, the page's own text, and whatever goes through `text` or
    /// `standard`. And every literal at all, which an entry must be among.
    fn shown_and_all() -> (Vec<(String, String)>, Vec<String>) {
        let (mut shown, mut all) = (Vec::new(), Vec::new());
        for (name, source) in files("ui") {
            let found: Vec<String> = if name.ends_with(".html") {
                page_words(&source)
            } else if name.ends_with(".js") {
                literals(&source, false)
                    .into_iter()
                    .map(|(_, text)| text)
                    .filter(|text| reads_as_words(text, false))
                    .collect()
            } else {
                continue;
            };
            all.extend(found.iter().cloned());
            shown.extend(
                found
                    .into_iter()
                    .filter(|text| !NOT_WORDS.contains(&text.as_str()))
                    .map(|text| (name.clone(), text)),
            );
        }
        for (name, source) in files("src") {
            if !name.ends_with(".rs") {
                continue;
            }
            let code = source.split("#[cfg(test)]").next().unwrap_or_default();
            for (before, text) in literals(code, true) {
                if name != "words.rs" {
                    all.push(text.clone());
                }
                // `words::text(…)`, or `text(…)` where the file takes it from here.
                let looked_up = before.ends_with("words::text(")
                    || before.ends_with("words::standard(")
                    || (source.contains("use crate::words::text;")
                        && before.strip_suffix("text(").is_some_and(|rest| {
                            !rest.ends_with(|c: char| c.is_alphanumeric() || c == '_')
                        }));
                if !NOT_LOOKED_UP.contains(&name.as_str())
                    && (looked_up || reads_as_words(&text, true))
                {
                    shown.push((name.clone(), text));
                }
            }
        }
        (shown, all)
    }

    #[test]
    fn every_sentence_shown_has_its_turkish_and_every_entry_is_shown() {
        let (shown, all) = shown_and_all();
        // Sanity: the scan sees the screens it is meant to.
        assert!(
            shown
                .iter()
                .any(|(file, text)| file == "index.html" && text == "Connect")
        );
        assert!(
            shown
                .iter()
                .any(|(file, text)| file == "local.js" && text == "Preparing")
        );
        assert!(shown.iter().any(|(file, _)| file == "stack.rs"));
        let missing: Vec<String> = shown
            .iter()
            .filter(|(_, text)| TURKISH.iter().all(|(en, _)| en != text))
            .map(|(file, text)| format!("{file}: {text}"))
            .collect();
        assert!(
            missing.is_empty(),
            "no Turkish in src/words.rs for:\n{}",
            missing.join("\n")
        );
        let unused: Vec<&str> = TURKISH
            .iter()
            .map(|(en, _)| *en)
            .filter(|en| !all.iter().any(|text| text == en))
            .collect();
        assert!(unused.is_empty(), "shown nowhere: {unused:?}");
    }

    #[test]
    fn the_scan_finds_sentences_in_code_and_pages_but_not_comments_or_names() {
        let js = "// Can't be seen\nconst a = t(\"Try again\"); el('x'); const b = `Hi ${name}`; key === \"Escape\";";
        let texts: Vec<String> = literals(js, false)
            .into_iter()
            .map(|(_, text)| text)
            .collect();
        assert_eq!(texts, ["Try again", "x", "Hi ${name}", "Escape"]);
        assert!(reads_as_words("Hi ${name}", false) && !reads_as_words("Escape", false));
        let rust = "let x: &'static str = \"Could not \\\n     go.\"; // \"Not this\"\nlet c = '\"'; let q = '\\''; let r = r#\"Not \"this\" either\"#; text(\"Done\")";
        let found = literals(rust, true);
        let texts: Vec<&str> = found.iter().map(|(_, text)| text.as_str()).collect();
        assert_eq!(texts, ["Could not go.", "Done"]);
        assert!(found[1].0.ends_with("text("));
        assert!(reads_as_words("Could not go.", true) && !reads_as_words("Done", true));
        assert_eq!(
            page_words(
                "<title>Back Up</title><p>Hi <b>there</b></p><input placeholder=\"Password\" />"
            ),
            ["Back Up", "Hi", "there", "Password"]
        );
    }

    #[test]
    fn the_pages_get_every_entry_in_turkish_and_none_in_english() {
        let words = words();
        let lang = words["lang"].as_str().unwrap();
        let count = words["words"].as_object().unwrap().len();
        assert_eq!(count, if lang == "tr" { TURKISH.len() } else { 0 });
    }

    #[test]
    fn each_english_entry_is_listed_once() {
        for (i, (en, tr)) in TURKISH.iter().enumerate() {
            assert!(!tr.is_empty() && tr != en, "{en}");
            assert!(
                TURKISH[i + 1..].iter().all(|(other, _)| other != en),
                "{en}"
            );
        }
    }
}
