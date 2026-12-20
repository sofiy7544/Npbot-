/** Середовище для test:stage6: як stage5, ШІ без ключів (провайдера вмикає сам тест). */
import "./stage5.env.js";

process.env.AI_PROVIDER = "";
process.env.OPENAI_API_KEY = "";
process.env.OPENAI_MODEL = "gpt-5.5";
process.env.ANTHROPIC_API_KEY = "";
process.env.AI_MODEL = "claude-opus-5-5";
