import { profiles } from './downloadProfiles.ts';

// Keep these six short strings with the picker, without making a separate
// request for translations before the user can see the options.
type Labels = [title: string, custom: string, quick: string, standard: string, full: string, hint: string];
const translations: Record<string, Labels> = {
  en: ['Pre-download', 'Custom', 'Quick start', 'Standard', 'All groups',
    'Quick start includes recent gear and one map. Standard adds recent models and up to three maps. Other assets load on demand.'],
  zh: ['预下载方案', '自选', '极速进入', '标准体验', '完整资源',
    '极速进入包含近期装备和一张地图。标准体验增加常用模型，最多预选三张地图。未选资源在游戏中按需加载。'],
  de: ['Vorabdownload', 'Eigene Auswahl', 'Schnellstart', 'Standard', 'Alle Gruppen',
    'Schnellstart lädt die letzte Ausrüstung und eine Karte. Standard ergänzt zuletzt genutzte Modelle und bis zu drei Karten. Der Rest lädt bei Bedarf.'],
  fr: ['Préchargement', 'Personnalisé', 'Démarrage rapide', 'Standard', 'Tous les groupes',
    'Le mode rapide inclut l’équipement récent et une carte. Le mode standard ajoute les modèles récents et jusqu’à trois cartes. Le reste est chargé à la demande.'],
  es: ['Descarga previa', 'Personalizada', 'Inicio rápido', 'Estándar', 'Todos los grupos',
    'Inicio rápido incluye equipo reciente y un mapa. Estándar incluye modelos recientes y hasta tres mapas. El resto se carga al jugar.'],
  it: ['Precaricamento', 'Personalizzato', 'Avvio rapido', 'Standard', 'Tutti i gruppi',
    'Avvio rapido include equipaggiamento recente e una mappa. Standard include modelli recenti e fino a tre mappe. Il resto si carica su richiesta.'],
  pt: ['Pré-download', 'Personalizado', 'Início rápido', 'Padrão', 'Todos os grupos',
    'O início rápido inclui equipamento recente e um mapa. O padrão inclui modelos recentes e até três mapas. O restante é carregado sob demanda.'],
  ja: ['事前ダウンロード', 'カスタム', 'クイック開始', '標準', '全グループ',
    'クイック開始は最近の装備とマップ1枚、標準は最近のモデルと最大3枚のマップを含みます。残りは必要に応じて読み込みます。'],
  ko: ['사전 다운로드', '사용자 지정', '빠른 시작', '표준', '모든 그룹',
    '빠른 시작은 최근 장비와 지도 1개를 포함합니다. 표준은 최근 모델과 지도 최대 3개를 포함합니다. 나머지는 필요할 때 불러옵니다.'],
  ru: ['Предзагрузка', 'Свой набор', 'Быстрый старт', 'Стандарт', 'Все группы',
    'Быстрый старт включает недавнее снаряжение и одну карту. Стандарт добавляет недавние модели и до трёх карт. Остальное загрузится в игре.'],
  pl: ['Pobieranie', 'Własny wybór', 'Szybki start', 'Standard', 'Wszystkie grupy',
    'Szybki start pobiera ostatni ekwipunek i jedną mapę. Standard dodaje ostatnie modele i maksymalnie trzy mapy. Reszta jest pobierana w razie potrzeby.'],
  ro: ['Descărcare', 'Personalizat', 'Pornire rapidă', 'Standard', 'Toate grupurile',
    'Pornirea rapidă include echipamentul recent și o hartă. Modul standard include modelele recente și până la trei hărți. Restul se încarcă la cerere.'],
  bg: ['Изтегляне', 'По избор', 'Бърз старт', 'Стандартен', 'Всички групи',
    'Бързият старт включва последната екипировка и една карта. Стандартният режим добавя скорошни модели и до три карти. Останалото се зарежда при нужда.'],
  th: ['ดาวน์โหลดล่วงหน้า', 'กำหนดเอง', 'เริ่มด่วน', 'มาตรฐาน', 'ทุกกลุ่ม',
    'เริ่มด่วนรวมอุปกรณ์ล่าสุดและแผนที่เดียว แบบมาตรฐานเพิ่มโมเดลล่าสุดและแผนที่สูงสุดสามแผนที่ ส่วนที่เหลือโหลดเมื่อจำเป็น'],
  vi: ['Tải trước', 'Tùy chọn', 'Bắt đầu nhanh', 'Tiêu chuẩn', 'Tất cả nhóm',
    'Bắt đầu nhanh gồm trang bị gần đây và một bản đồ. Tiêu chuẩn thêm mô hình gần đây và tối đa ba bản đồ. Phần còn lại được tải khi cần.'],
};

export function profileLabels(language: string) {
  const labels = translations[language] ?? translations.en;
  return { title: labels[0], options: profiles.map((value, i) => ({ value, label: labels[i + 1] })), hint: labels[5] };
}
