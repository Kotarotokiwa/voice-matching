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
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { title, artist } = req.body || {};
  if (typeof title !== 'string' || !title.trim() || title.length > 100 || String(artist || '').length > 100) {
    return res.status(400).json({ error: '曲名とアーティスト名は100文字以内で入力してください。' });
  }

  const prompt = `あなたは音楽の専門家です。以下の曲について、歌唱データをJSON形式で返してください。

曲名：${title}
アーティスト：${artist || "不明"}

以下のJSON形式のみで返してください（説明文は不要、コードブロックも不要）：
{
  "title": "曲名",
  "artist": "アーティスト名",
  "genre": "J-POP または 洋楽 または アニソン または その他",
  "vocalRange": {"low": MIDIノート番号(40-60の整数), "high": MIDIノート番号(60-85の整数)},
  "leap": メロディ跳躍度(1-5の整数),
  "highNoteFreq": 高音出現頻度(1-5の整数),
  "tempo": BPM(整数),
  "rhythmType": "straight または offbeat または complex",
  "rhythmDiff": リズム難易度(1-5の整数)
}

MIDIノート番号の目安：C3=48, E3=52, G3=55, C4=60, E4=64, G4=67, C5=72, E5=76`;

  try {
    const denied = await checkAccess(req);
    if (denied) return res.status(denied[0]).json({ error: denied[1] });

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 500,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const data = await response.json();
    const text = data.content?.map(c => c.text || '').join('');
    const clean = text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean);

    return res.status(200).json(parsed);
  } catch (e) {
    console.error('API error:', e);
    return res.status(500).json({ error: '曲の分析に失敗しました' });
  }
}
