import { describe, expect, test } from "vitest";
import {
  PERSONAL_LOGIN_LOCALES,
  personalLoginCss,
  personalLoginMessages,
  personalLoginPage,
  personalLoginScript,
} from "./personal-login-page.js";

const MESSAGE_KEYS = Object.keys(personalLoginMessages.en) as Array<
  keyof typeof personalLoginMessages.en
>;

describe("personal login page", () => {
  test("provides a complete nine-language static message dictionary", () => {
    expect(PERSONAL_LOGIN_LOCALES).toEqual([
      "en",
      "zh-CN",
      "ja",
      "ko",
      "es",
      "fr",
      "pt-BR",
      "ru",
      "ar",
    ]);
    for (const locale of PERSONAL_LOGIN_LOCALES) {
      const messages = personalLoginMessages[locale];
      for (const key of MESSAGE_KEYS) {
        expect(messages[key], `${locale}.${key}`).toBeTypeOf("string");
        expect(messages[key].trim(), `${locale}.${key}`).not.toBe("");
      }
      expect(messages.remainingAttempts).toContain("{count}");
      expect(messages.tooManyAttempts).toContain("{retry}");
      if (locale !== "en") {
        expect(messages.invalidCredentials).not.toBe(personalLoginMessages.en.invalidCredentials);
        expect(messages.serviceUnavailable).not.toBe(personalLoginMessages.en.serviceUnavailable);
        expect(messages.networkError).not.toBe(personalLoginMessages.en.networkError);
      }
    }
  });

  test("selects browser languages, supports RTL, and distinguishes all error classes", () => {
    expect(personalLoginScript).toContain("navigator.languages");
    for (const locale of PERSONAL_LOGIN_LOCALES) {
      expect(personalLoginScript).toContain(`"${locale}"`);
    }
    expect(personalLoginScript).toContain('locale === "ar" ? "rtl" : "ltr"');
    expect(personalLoginScript).toContain("messages.tooManyAttempts");
    expect(personalLoginScript).toContain("messages.invalidCredentials");
    expect(personalLoginScript).toContain("messages.networkError");
    expect(personalLoginScript).toContain("messages.serviceUnavailable");
    expect(personalLoginScript).toContain("response.status === 429");
    expect(personalLoginScript).toContain("response.status === 401");
    expect(personalLoginCss).toContain('html[dir="rtl"]');
    expect(personalLoginCss).toContain("inset-inline-end");
    expect(personalLoginCss).toContain("padding-inline-end");
    expect(personalLoginPage).not.toContain("登录 Paseo");
    expect(personalLoginPage).toContain('data-login-text="heading"');
  });
});
