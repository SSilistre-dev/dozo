import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import {
  askOptionLetter,
  dozoAskAnswerText,
  dozoAskChosen,
  dozoAskQuestions,
} from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import { plainAskTitle } from "../../lib/cards/ask-title";
import { native } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";

export { dozoIsQuestionsCard } from "@rakazo/core";

const styles = StyleSheet.create({
  option: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  optionLetter: {
    alignItems: "center",
    borderRadius: 7,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
});

/**
 * A card with several questions, or one that takes several options: every question stacked with
 * its options, each tapped on or off, and one Send once each question has an answer.
 */
export function DozoAskQuestions({
  block,
  canAnswer,
  onAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  canAnswer: boolean;
  onAnswer: (answer: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  const questions = dozoAskQuestions(block);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string>();
  const answered = block.status === "answered" || sent !== undefined;
  // A typed reply answers the card too; then no option is marked.
  const chosen = answered
    ? dozoAskChosen(questions, block.status === "answered" ? block.answer : sent)
    : undefined;
  const closed = answered || !canAnswer || sending;
  const ready = picked.every((ids) => ids.length > 0);

  function toggle(index: number, id: string, multiSelect: boolean) {
    setPicked((now) =>
      now.map((ids, at) =>
        at !== index
          ? ids
          : ids.includes(id)
            ? ids.filter((value) => value !== id)
            : multiSelect
              ? [...ids, id]
              : [id],
      ),
    );
  }

  async function send() {
    const answer = dozoAskAnswerText(questions, picked);
    setSending(true);
    try {
      await onAnswer(answer);
      setSent(answer);
    } catch (error) {
      Alert.alert(t`Could not submit answer`, errorText(error, t`Please try again.`));
    } finally {
      setSending(false);
    }
  }

  return (
    <View
      style={{
        maxWidth: 576,
        borderRadius: 18,
        backgroundColor: tokens.card,
        paddingHorizontal: 16,
        paddingVertical: 14,
        gap: 16,
      }}
    >
      {block.detail ? (
        <Text style={{ color: tokens.foreground, ...typeScale.secondary }}>{block.detail}</Text>
      ) : null}
      {questions.map((question, index) => (
        <View key={question.text} style={{ gap: 8 }}>
          <Text
            style={{
              color: answered ? tokens.mutedForeground : tokens.foreground,
              ...typeScale.cardTitle,
            }}
          >
            {plainAskTitle(question.text)}
          </Text>
          {question.actions.map((action, at) => {
            const ids = chosen?.[index] ?? picked[index] ?? [];
            const on = ids.includes(action.id);
            // An answered question keeps only its choice; one closed without a choice keeps all.
            if (chosen && !on) return null;
            return (
              <Pressable
                key={action.id}
                accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                accessibilityLabel={action.label}
                accessibilityState={{ disabled: closed, checked: on }}
                disabled={closed}
                onPress={() => toggle(index, action.id, Boolean(question.multiSelect))}
                style={({ pressed }) => [
                  styles.option,
                  {
                    backgroundColor: pressed ? native.fillPressed : native.page,
                    opacity: closed && !on ? 0.6 : 1,
                  },
                ]}
              >
                <View
                  style={[
                    styles.optionLetter,
                    on
                      ? { backgroundColor: tokens.foreground }
                      : { borderWidth: 1, borderColor: tokens.border },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "500",
                      color: on ? tokens.background : tokens.mutedForeground,
                    }}
                  >
                    {askOptionLetter(at)}
                  </Text>
                </View>
                <Text style={{ ...typeScale.body, flex: 1, color: tokens.foreground }}>
                  {action.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
      {answered || !canAnswer ? null : (
        <NativeActionButton
          label={t`Send`}
          disabled={!ready}
          busy={sending}
          onPress={() => void send()}
        />
      )}
    </View>
  );
}
