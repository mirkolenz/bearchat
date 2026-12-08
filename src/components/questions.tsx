import type { FormEvent } from "react";

import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire";
import { t } from "@/i18n";
import type { Answers, Question } from "@/lib/tools/ask";

// the form field of a question, which holds its chosen and written answers
const fieldName = (index: number) => `question-${index}`;

interface QuestionsFormProps {
  questions: Question[];
  onAnswer: (answers: Answers) => void;
}

/** Asks the questions of the model one at a time, with their options, another answer, and skipping optional ones. */
export function QuestionsForm({ questions, onAnswer }: QuestionsFormProps) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onAnswer(
      questions.map(({ question }, index) => ({
        question,
        answers: data
          .getAll(fieldName(index))
          .flatMap((value) =>
            typeof value === "string" && value.trim() !== "" ? [value.trim()] : [],
          ),
      })),
    );
  };

  return (
    <Questionnaire
      items={questions.map(({ options = [], optional = false }, index) => ({
        name: fieldName(index),
        required: !optional,
        choices: options.map((value) => ({ value })),
      }))}
      onSubmit={submit}
      className="rounded-3xl border p-4"
    >
      {questions.length > 1 && (
        <QuestionnaireProgress
          aria-label={t(($) => $.ask.progressLabel)}
          render={(props, { current, total }) => (
            <div {...props}>{t(($) => $.ask.progress, { current, total })}</div>
          )}
        />
      )}
      {questions.map(({ question, options = [], multiple = false, optional = false }, index) => (
        <QuestionnaireItem
          key={index}
          name={fieldName(index)}
          required={!optional}
          multiple={multiple}
        >
          <QuestionnaireTitle>{question}</QuestionnaireTitle>
          <QuestionnaireChoices>
            {options.map((option, choice) => (
              <QuestionnaireChoice key={choice} value={option}>
                {option}
              </QuestionnaireChoice>
            ))}
            <QuestionnaireInput
              aria-label={t(($) => $.ask.other)}
              placeholder={t(($) => (options.length === 0 ? $.ask.answer : $.ask.other))}
            />
          </QuestionnaireChoices>
          <QuestionnaireError>
            {t(($) => (optional ? $.ask.answerOrSkip : $.ask.answerRequired))}
          </QuestionnaireError>
        </QuestionnaireItem>
      ))}
      <QuestionnaireActions>
        <QuestionnairePrevious>{t(($) => $.ask.previous)}</QuestionnairePrevious>
        <QuestionnaireSkip>{t(($) => $.ask.skip)}</QuestionnaireSkip>
        <QuestionnaireNext>{t(($) => $.ask.next)}</QuestionnaireNext>
        <QuestionnaireSubmit>{t(($) => $.ask.submit)}</QuestionnaireSubmit>
      </QuestionnaireActions>
    </Questionnaire>
  );
}
