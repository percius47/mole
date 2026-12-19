import OpenAI from "openai";

const client = new OpenAI();

export async function run() {
  const res = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hello" }],
  });
  return res.choices[0]?.message?.content;
}
