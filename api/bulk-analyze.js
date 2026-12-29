export const maxDuration = 30;

const SUPABASE_URL = 'https://qnsidtuqmzyxtymjjrjt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_rMlfXlLVCwhfEYoPT7aYyg_1u5xuopE';

// ログイン確認と、1日の利用回数チェック（問題があれば断る理由を返す）
async function checkAccess(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return [401, 'AI機能を使うにはログインしてください。'];
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_ai_quota`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (r.status === 401 || r.status === 403) return [401, 'ログインの期限が切れました。もう一度ログインしてください。'];
  if (!r.ok) return [503, '利用回数を確認できませんでした。少し待ってから試してください。'];
  const result = await r.json();
  if (result === 'user_limit') return [429, '今日のAI利用回数の上限（20回）に達しました。また明日試してください。'];
  if (result !== 'ok') return [429, '本日のAI利用が全体の上限に達しました。また明日試してください。'];
  return null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { artist } = req.body || {};
  if (typeof artist !== 'string' || !artist.trim() || artist.length > 100) {
    return res.status(400).json({ error: 'アーティスト名を100文字以内で入力してください。' });
  }

  try {
    const denied = await checkAccess(req);
    if (denied) return res.status(denied[0]).json({ error: denied[1] });

    // ── Step 1: iTunes APIで実在する曲名を取得 ──────────────
    const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&media=music&entity=song&limit=50&country=jp`;
    const itunesRes = await fetch(itunesUrl);
    const itunesData = await itunesRes.json();

    // 入力が「king」や「キングヌー」でも、iTunesの正式な歌手名を1組に決める
    const songs = (itunesData.results || []).filter(r => r.artistName && r.trackName);
    const norm = t => t.normalize('NFKC').toLowerCase().replace(/[\s・\-_]/g, '');
    const query = norm(artist);
    const counts = {};
    for (const r of songs) counts[r.artistName] = (counts[r.artistName] || 0) + 1;
    const names = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    const official =
      names.find(n => norm(n) === query) ||
      names.find(n => norm(n).includes(query)) ||
      names[0];

    // その歌手の曲だけを、重複なしで最大15曲
    const uniqueTitles = [...new Set(songs.filter(r => r.artistName === official).map(r => r.trackName))].slice(0, 15);

    if (uniqueTitles.length === 0) {
      return res.status(404).json({ error: `「${artist}」の曲がiTunesで見つかりませんでした。曲名を確認してください。` });
    }

    // ── Step 2: 取得した曲名リストをClaudeに渡して音域・難易度を分析 ──
    const songList = uniqueTitles.map((t, i) => `${i+1}. ${t}`).join('\n');
    
    const prompt = `以下は「${official}」の実際の曲リストです。各曲の歌唱データをJSON配列で返してください。

曲リスト：
${songList}

以下のJSON配列形式のみで返してください（説明文・コードブロック不要）：
[
  {
    "title": "曲名（上記リストから正確に）",
    "artist": "${official}",
    "genre": "J-POP または 洋楽 または アニソン",
    "vocalRange": {"low": MIDIノート番号(40-60の整数), "high": MIDIノート番号(60-85の整数)},
    "leap": メロディ跳躍度(1-5の整数),
    "highNoteFreq": 高音出現頻度(1-5の整数),
    "tempo": BPM(整数),
    "rhythmType": "straight または offbeat または complex",
    "rhythmDiff": リズム難易度(1-5の整数)
  }
]

MIDIノート番号の目安：C3=48, E3=52, G3=55, C4=60, E4=64, G4=67, C5=72, E5=76
全${uniqueTitles.length}曲分返してください。`;

    const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 3000,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const claudeData = await claudeRes.json();
    const text = claudeData.content?.map(c => c.text || '').join('') || '';
    const clean = text.replace(/```json|```/g, '').trim();
    const jsonMatch = clean.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw new Error('JSON not found');
    const parsed = JSON.parse(jsonMatch[0]);

    // 曲名と歌手名はAIの返答ではなく、iTunesの正式なものを使う
    const byTitle = new Map(parsed.map(s => [norm(String(s.title || '')), s]));
    const result = uniqueTitles
      .filter(t => byTitle.has(norm(t)))
      .map(t => ({ ...byTitle.get(norm(t)), title: t, artist: official }));
    if (result.length === 0) throw new Error('No matching songs');

    return res.status(200).json({ songs: result });

  } catch (e) {
    console.error('Bulk API error:', e);
    return res.status(500).json({ error: '一括分析に失敗しました。もう一度試してください。' });
  }
}
