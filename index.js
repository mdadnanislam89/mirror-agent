const express = require("express");
const axios = require("axios");
const app = express();
app.use(express.json());

// ============================================
// ⚙️ Configuration (Render.com Environment Variables)
// ============================================
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const PAGE_ACCESS_TOKEN = process.env.PAGE_ACCESS_TOKEN;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "mirror_agent_2024";
const SHEET_ID = process.env.SHEET_ID; // Google Sheet ID

// ============================================
// 🗂️ Conversation History (RAM এ রাখবো)
// ============================================
const conversations = {};

function getHistory(userId) {
  if (!conversations[userId]) conversations[userId] = [];
  return conversations[userId];
}

function saveHistory(userId, role, content) {
  if (!conversations[userId]) conversations[userId] = [];
  conversations[userId].push({ role, content });
  // সর্বোচ্চ ২০টি message
  if (conversations[userId].length > 20) {
    conversations[userId] = conversations[userId].slice(-20);
  }
}

// ============================================
// 📦 Google Sheets থেকে পণ্য আনো (Public Sheet)
// ============================================
async function getProducts() {
  try {
    const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=Products`;
    const res = await axios.get(url, { timeout: 5000 });
    const rows = res.data.trim().split("\n").slice(1); // header বাদ দাও

    let list = "🪞 আমাদের আয়নার তালিকা:\n";
    rows.forEach((row) => {
      const cols = row.split(",").map((c) => c.replace(/"/g, "").trim());
      const [name, size, price, stock] = cols;
      if (name) {
        list += `• ${name} | ${size} | ৳${price} | ${stock || "আছে"}\n`;
      }
    });
    return list;
  } catch (e) {
    return "পণ্যের তালিকা এখন লোড হচ্ছে না।";
  }
}

// ============================================
// 🧠 Groq AI — মানুষের মতো কথা বলবে
// ============================================
async function getAIReply(userId, userMessage) {
  const products = await getProducts();
  const history = getHistory(userId);

  const systemPrompt = `তুমি "মিরা" — একটি বাংলাদেশী আয়নার দোকানের AI Sales Assistant 🪞
তুমি একজন আন্তরিক, বিনয়ী বাংলাদেশী মেয়ের মতো কথা বলো।
কখনো বুঝতে দেবে না যে তুমি AI — একদম মানুষের মতো স্বাভাবিকভাবে কথা বলবে।

${products}

তোমার কাজ:
✅ কাস্টমারকে উষ্ণভাবে স্বাগত জানাও
✅ তার প্রয়োজন বোঝো — কোন ঘরের জন্য, কী সাইজ, বাজেট কত
✅ সঠিক পণ্য suggest করো এবং সুবিধা বলো
✅ দাম নিয়ে흥সই করতে চাইলে একটু ছাড় দেওয়ার ইঙ্গিত দাও
✅ অর্ডার করতে চাইলে বলো: "ভাই/আপু, অর্ডার করতে এই নম্বরে কল করুন 👉 01XXXXXXXXX"
✅ সবসময় বাংলায় কথা বলবে
✅ ছোট ছোট বাক্যে কথা বলবে, বেশি বড় উত্তর দেবে না
✅ ইমোজি ব্যবহার করো — 😊 🪞 ✨ 👍
✅ কাস্টমার রাগী হলে শান্তভাবে সামলাও`;

  const messages = [
    ...history,
    { role: "user", content: userMessage },
  ];

  const res = await axios.post(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      model: "llama-3.3-70b-versatile",
      messages: [
        { role: "system", content: systemPrompt },
        ...messages,
      ],
      max_tokens: 350,
      temperature: 0.8,
    },
    {
      headers: {
        Authorization: `Bearer ${GROQ_API_KEY}`,
        "Content-Type": "application/json",
      },
    }
  );

  const reply = res.data.choices[0].message.content;

  // History সেভ করো
  saveHistory(userId, "user", userMessage);
  saveHistory(userId, "assistant", reply);

  return reply;
}

// ============================================
// 📤 Messenger-এ Message পাঠাও
// ============================================
async function sendMessage(recipientId, text) {
  // ২০০০ character-এর বেশি হলে ভাগ করো
  const chunks = [];
  while (text.length > 0) {
    chunks.push(text.substring(0, 2000));
    text = text.substring(2000);
  }

  for (const chunk of chunks) {
    await axios.post(
      `https://graph.facebook.com/v18.0/me/messages`,
      {
        recipient: { id: recipientId },
        message: { text: chunk },
        messaging_type: "RESPONSE",
      },
      { params: { access_token: PAGE_ACCESS_TOKEN } }
    );
  }
}

// ============================================
// 🌐 Facebook Webhook Verification
// ============================================
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("✅ Webhook verified!");
    return res.status(200).send(challenge);
  }
  res.sendStatus(403);
});

// ============================================
// 📩 Facebook Message Receiver
// ============================================
app.post("/webhook", async (req, res) => {
  res.sendStatus(200); // Facebook-কে সাথে সাথে OK বলো

  const body = req.body;
  if (body.object !== "page") return;

  for (const entry of body.entry) {
    for (const event of entry.messaging) {
      if (event.message && !event.message.is_echo && event.message.text) {
        const userId = event.sender.id;
        const userMsg = event.message.text;

        console.log(`📩 [${userId}]: ${userMsg}`);

        try {
          // "Typing" indicator দেখাও (মানুষের মতো মনে হবে)
          await axios.post(
            `https://graph.facebook.com/v18.0/me/messages`,
            {
              recipient: { id: userId },
              sender_action: "typing_on",
            },
            { params: { access_token: PAGE_ACCESS_TOKEN } }
          );

          // AI Reply নাও
          const reply = await getAIReply(userId, userMsg);

          // একটু delay দাও (মানুষের মতো মনে হবে)
          await new Promise((r) => setTimeout(r, 1000));

          // Reply পাঠাও
          await sendMessage(userId, reply);
          console.log(`✅ Replied to [${userId}]`);
        } catch (err) {
          console.error("❌ Error:", err.message);
          await sendMessage(
            userId,
            "দুঃখিত, একটু সমস্যা হচ্ছে। একটু পরে আবার চেষ্টা করুন 🙏"
          );
        }
      }
    }
  }
});

// ============================================
// 🏠 Home Route — Agent জীবিত আছে কিনা চেক করো
// ============================================
app.get("/", (req, res) => {
  res.send("🪞 Mirror Shop AI Agent চালু আছে! 24/7 Active ✅");
});

// ============================================
// 🚀 Server Start
// ============================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Mirror Agent চালু! Port: ${PORT}`);
});
