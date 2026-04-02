import { useState, useCallback } from "react";
import { sendChatMessage }                  from "../services/api";
import { parseApiResponse }                 from "../services/responseParser";
import { computeHealthFromKPIs, buildHistoryEntry } from "../utils/healthScore";
import type { HistoryEntry }  from "../utils/healthScore";
import type { AIInsights }    from "../components/AIInsightsPanel";
import type { KPI, Chart as ParsedChart } from "../services/responseParser";

/**
 * useChat — central state hub for the chat + dashboard.
 *
 * REFACTORED:
 *  - Analyses now accumulate in an array instead of being replaced
 *  - Each analysis bundles: query, answer, kpis, charts, ai_insights, health_score
 *  - Query text is captured from user messages and paired with analysis
 *  - New analyses append to bottom (scroll position preserved for old content)
 */

export interface Message {
  role:   "user" | "ai";
  text:   string;
  kpis?:  KPI[];
  charts?: ParsedChart[];
}

export interface Chat {
  id:       number;
  name:     string;
  messages: Message[];
  analyses?: Analysis[];
  history?: HistoryEntry[];
  lastScore?: number | null;
}

export interface Analysis {
  id:           string;           // timestamp-based unique ID
  query:        string;           // user's query text
  answer:       string;           // LLM response (HTML)
  kpis:         KPI[];            // KPI array
  charts:       ParsedChart[];    // chart data
  ai_insights:  AIInsights | null;
  health_score: number | null;
  timestamp:    Date;
}

export default function useChat() {
  const [chats, setChats] = useState<Chat[]>([
    { id: 1, name: "Session 1", messages: [], analyses: [], history: [], lastScore: null },
  ]);
  const [activeChatId, setActiveChatId] = useState<number>(1);
  const [analyzingChatIds, setAnalyzingChatIds] = useState<number[]>([]);

  const sendMessage = useCallback(
    async (text: string) => {
      const chatId = activeChatId;
      const userMsg: Message = { role: "user", text };

      // Optimistically append user message
      setChats((prev) =>
        prev.map((chat) =>
          chat.id === chatId
            ? { ...chat, messages: [...chat.messages, userMsg] }
            : chat
        )
      );

      setAnalyzingChatIds((prev) => (
        prev.includes(chatId) ? prev : [...prev, chatId]
      ));

      try {
        const data   = await sendChatMessage(text);
        const parsed = parseApiResponse(data);

        // parsed.answerText is already-formatted HTML — do NOT re-format.
        const aiMsg: Message = {
          role:   "ai",
          text:   parsed.answerText,
          kpis:   parsed.kpis,
          charts: parsed.charts,
        };

        const healthResult = computeHealthFromKPIs(parsed.kpis);
        const healthScore = healthResult?.score ?? null;
        const hasAnalysisContent = Boolean(
          parsed.answerText || parsed.kpis.length > 0 || parsed.charts.length > 0 || parsed.ai_insights
        );

        const newAnalysis: Analysis = {
          id:           `analysis-${Date.now()}`,
          query:        text,
          answer:       parsed.answerText,
          kpis:         parsed.kpis,
          charts:       parsed.charts,
          ai_insights:  parsed.ai_insights,
          health_score: healthScore,
          timestamp:    new Date(),
        };

        setChats((prev) =>
          prev.map((chat) => {
            if (chat.id !== chatId) return chat;

            const nextMessages = [...chat.messages, aiMsg];
            if (!hasAnalysisContent) {
              return { ...chat, messages: nextMessages };
            }

            const nextAnalyses = [...(chat.analyses ?? []), newAnalysis];
            let nextHistory = chat.history ?? [];
            let nextLastScore = chat.lastScore ?? null;

            if (parsed.kpis.length > 0 && healthResult) {
              const entry = buildHistoryEntry(healthResult, chat.lastScore ?? null);
              nextHistory = [entry, ...nextHistory].slice(0, 30);
              nextLastScore = healthResult.score;
            }

            return {
              ...chat,
              messages: nextMessages,
              analyses: nextAnalyses,
              history: nextHistory,
              lastScore: nextLastScore,
            };
          })
        );
      } catch (err) {
        console.error("[useChat] sendMessage error:", err);

        const errMsg: Message = {
          role: "ai",
          text: "<p>Analysis failed. Please check your connection and retry.</p>",
        };
        setChats((prev) =>
          prev.map((chat) =>
            chat.id === chatId
              ? { ...chat, messages: [...chat.messages, errMsg] }
              : chat
          )
        );
      } finally {
        setAnalyzingChatIds((prev) => prev.filter((id) => id !== chatId));
      }
    },
    [activeChatId]
  );

  const addSystemMessage = useCallback(
    (text: string) => {
      const systemMsg: Message = { role: "ai", text };

      setChats((prev) =>
        prev.map((chat) =>
          chat.id === activeChatId
            ? { ...chat, messages: [...chat.messages, systemMsg] }
            : chat
        )
      );
    },
    [activeChatId]
  );

  const activeChat = chats.find((chat) => chat.id === activeChatId);
  const analyses = activeChat?.analyses ?? [];
  const history = activeChat?.history ?? [];
  const isAnalyzing = analyzingChatIds.includes(activeChatId);

  return {
    chats,
    setChats,
    activeChatId,
    setActiveChatId,
    sendMessage,
    addSystemMessage,
    analyses,
    isAnalyzing,
    history,
  };
}
