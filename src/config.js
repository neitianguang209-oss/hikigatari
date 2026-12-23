// Supabase Edge Function(コード譜の取り込み・同期・端末の鍵)
export const FN_URL = 'https://gzayrjlhruhvklsidraw.supabase.co/functions/v1/hikigatari';
// 原曲の YouTube の動画を探す(曲と合わせる)
export const YT_FN_URL = 'https://gzayrjlhruhvklsidraw.supabase.co/functions/v1/hikigatari-yt';
export const YAKU_FN_URL = 'https://gzayrjlhruhvklsidraw.supabase.co/functions/v1/hikigatari-yaku';
// 曲名の読みがな(五十音順)と、いまの人気曲・新しい譜面
export const FIND_FN_URL = 'https://gzayrjlhruhvklsidraw.supabase.co/functions/v1/hikigatari-find';
// 自分の音源ファイルを端末どうしで共有する(非公開の置き場への、期限つきの URL をもらう)
export const AUDIO_FN_URL = 'https://gzayrjlhruhvklsidraw.supabase.co/functions/v1/hikigatari-audio';
// 「埋め込んだ YouTube に自分の Premium が届いたか」の試し結果を送る先(書き込みだけできる診断用の表 hikigatari_premtest)
export const SB_URL = 'https://gzayrjlhruhvklsidraw.supabase.co';
export const SB_PK = 'sb_publishable_-sNQxpwsU7JxhPF9S2vn5A_-CCTqQZL';
export const APP_VERSION = '1.51.0';
