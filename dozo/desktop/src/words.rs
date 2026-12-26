//! The words of the menus and of the Settings window, in the app's language where we have it:
//! English, and Turkish when the language the person chose in the app is Turkish (the system's
//! while the app's is not known yet). The other windows are English only.

use std::sync::atomic::{AtomicU8, Ordering};

/// English, and its Turkish.
const TURKISH: &[(&str, &str)] = &[
    ("Settings…", "Ayarlar…"),
    ("Settings", "Ayarlar"),
    ("Change Server…", "Sunucuyu Değiştir…"),
    ("Reload", "Yeniden Yükle"),
    ("Connect Phone…", "Telefonu Bağla…"),
    ("Back Up…", "Yedekle…"),
    ("Restore…", "Geri Yükle…"),
    ("Reset Password…", "Parolayı Sıfırla…"),
    ("Save Diagnostics…", "Tanılamayı Kaydet…"),
    // `local_delete.rs`.
    ("Delete Local Server Data…", "Yerel Sunucu Verilerini Sil…"),
    (
        "Delete the server on this computer and everything on it ({size})? Its chats are gone for good. Backups you saved stay.",
        "Bu bilgisayardaki sunucu ve üzerindeki her şey ({size}) silinsin mi? Sohbetleri kalıcı olarak silinir. Kaydettiğiniz yedekler kalır.",
    ),
    ("Delete", "Sil"),
    ("There is nothing to delete.", "Silinecek bir şey yok."),
    (
        "Another backup or restore is under way.",
        "Başka bir yedekleme ya da geri yükleme sürüyor.",
    ),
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
