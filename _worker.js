export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === "/api/analyze-food" && request.method === "POST") {
      return analyzeFood(request, env);
    }

    if (url.pathname === "/api/read-barcode" && request.method === "POST") {
      return readBarcodeFromPhoto(request, env);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "API endpoint not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};

async function analyzeFood(request, env) {
  try {
    const apiKey = env.OPENAI_API_KEY;
    const model = env.OPENAI_MODEL || "gpt-4.1-mini";

    if (!apiKey) {
      return json({ error: "OPENAI_API_KEY не настроен в Cloudflare Pages → Settings → Environment variables." }, 500);
    }

    const body = await request.json();
    const imageBase64 = body.imageBase64;
    const mimeType = body.mimeType || "image/jpeg";

    if (!imageBase64) {
      return json({ error: "Нет изображения. Отправь imageBase64." }, 400);
    }

    if (imageBase64.length > 8_000_000) {
      return json({ error: "Фото слишком большое. Сожми изображение или сделай фото меньшего размера." }, 413);
    }

    const prompt = `Ты нутрициологический помощник. По фото еды оцени состав блюда.
Верни только JSON без markdown.
Формат:
{
  "items": [
    {"name": "название", "grams": 100, "kcal": 120, "protein": 10, "fat": 5, "carbs": 12}
  ],
  "total": {"kcal": 0, "protein": 0, "fat": 0, "carbs": 0},
  "confidence": "низкая/средняя/высокая",
  "note": "короткое предупреждение о примерности оценки"
}
Правила:
- Если порция непонятна, оцени диапазон средним значением.
- Не выдумывай бренд. Оцени еду на тарелке.
- Калории и БЖУ должны быть реалистичными.
- Все числа округляй до целых, кроме БЖУ можно с одним знаком.`;

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        input: [{
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_image", image_url: `data:${mimeType};base64,${imageBase64}` }
          ]
        }],
        text: {
          format: {
            type: "json_schema",
            name: "food_estimate",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["items", "total", "confidence", "note"],
              properties: {
                items: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["name", "grams", "kcal", "protein", "fat", "carbs"],
                    properties: {
                      name: { type: "string" },
                      grams: { type: "number" },
                      kcal: { type: "number" },
                      protein: { type: "number" },
                      fat: { type: "number" },
                      carbs: { type: "number" }
                    }
                  }
                },
                total: {
                  type: "object",
                  additionalProperties: false,
                  required: ["kcal", "protein", "fat", "carbs"],
                  properties: {
                    kcal: { type: "number" },
                    protein: { type: "number" },
                    fat: { type: "number" },
                    carbs: { type: "number" }
                  }
                },
                confidence: { type: "string" },
                note: { type: "string" }
              }
            }
          }
        }
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return json({ error: data?.error?.message || "OpenAI API error", raw: data }, response.status);
    }

    const text = data.output_text || extractOutputText(data);
    if (!text) {
      return json({ error: "OpenAI не вернул текстовый JSON.", raw: data }, 502);
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return json({ error: "Не удалось разобрать JSON от ИИ.", output: text }, 502);
    }

    return json(normalizeFoodEstimate(parsed), 200);
  } catch (err) {
    return json({ error: err.message || String(err) }, 500);
  }
}


async function readBarcodeFromPhoto(request, env) {
  try {
    const apiKey = env.OPENAI_API_KEY;
    const model = env.OPENAI_MODEL || "gpt-4.1-mini";

    if (!apiKey) {
      return json({ error: "OPENAI_API_KEY не настроен в Cloudflare Pages → Settings → Environment variables." }, 500);
    }

    const body = await request.json();
    const imageBase64 = body.imageBase64;
    const mimeType = body.mimeType || "image/jpeg";

    if (!imageBase64) {
      return json({ error: "Нет изображения. Отправь imageBase64." }, 400);
    }

    if (imageBase64.length > 8_000_000) {
      return json({ error: "Фото слишком большое. Сожми изображение или сделай фото меньшего размера." }, 413);
    }

    const prompt = `На фото может быть штрих-код EAN/UPC или QR-код товара.
Твоя задача — прочитать код. Верни только JSON.
Формат:
{
  "code": "цифры или текст кода",
  "type": "barcode/qr/unknown",
  "confidence": "низкая/средняя/высокая",
  "note": "коротко"
}
Правила:
- Если видишь обычный товарный штрих-код, верни только цифры без пробелов.
- Если код не читается, верни пустую строку в code.
- Не выдумывай код, если он не виден.`;

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        input: [{
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_image", image_url: `data:${mimeType};base64,${imageBase64}` }
          ]
        }],
        text: {
          format: {
            type: "json_schema",
            name: "barcode_read",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["code", "type", "confidence", "note"],
              properties: {
                code: { type: "string" },
                type: { type: "string" },
                confidence: { type: "string" },
                note: { type: "string" }
              }
            }
          }
        }
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return json({ error: data?.error?.message || "OpenAI API error", raw: data }, response.status);
    }

    const text = data.output_text || extractOutputText(data);
    if (!text) {
      return json({ error: "OpenAI не вернул текстовый JSON.", raw: data }, 502);
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return json({ error: "Не удалось разобрать JSON от ИИ.", output: text }, 502);
    }

    parsed.code = String(parsed.code || "").replace(/\s+/g, "");
    parsed.type = String(parsed.type || "unknown");
    parsed.confidence = String(parsed.confidence || "средняя");
    parsed.note = String(parsed.note || "");

    return json(parsed, 200);
  } catch (err) {
    return json({ error: err.message || String(err) }, 500);
  }
}

function extractOutputText(data) {
  try {
    const parts = [];
    for (const item of data.output || []) {
      for (const c of item.content || []) {
        if (c.type === "output_text" && c.text) parts.push(c.text);
      }
    }
    return parts.join("\n");
  } catch {
    return "";
  }
}

function normalizeFoodEstimate(x) {
  const items = Array.isArray(x.items) ? x.items.map(i => ({
    name: String(i.name || "Еда по фото"),
    grams: n(i.grams),
    kcal: n(i.kcal),
    protein: n(i.protein),
    fat: n(i.fat),
    carbs: n(i.carbs)
  })) : [];

  const total = x.total || {};
  const sum = items.reduce((a, i) => {
    a.kcal += i.kcal; a.protein += i.protein; a.fat += i.fat; a.carbs += i.carbs;
    return a;
  }, { kcal: 0, protein: 0, fat: 0, carbs: 0 });

  return {
    items,
    total: {
      kcal: n(total.kcal || sum.kcal),
      protein: n(total.protein || sum.protein),
      fat: n(total.fat || sum.fat),
      carbs: n(total.carbs || sum.carbs)
    },
    confidence: String(x.confidence || "средняя"),
    note: String(x.note || "Оценка примерная. Для точности проверь граммы вручную.")
  };
}

function n(v) {
  const x = Number(v);
  return Number.isFinite(x) ? Math.round(x * 10) / 10 : 0;
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      ...corsHeaders(),
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  };
}
