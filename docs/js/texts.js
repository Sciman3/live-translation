// The app's own words in both languages, and which one is showing.
//
// "Holder" is the person running the app: its buttons and messages are in their language, and
// their half of the table is the upright one. Either person can be the holder.

import { STORAGE_KEYS } from './config.js';
import { PHONE_TEXTS } from './phoneTexts.js';

export const TEXTS = {
  en: {
    ...PHONE_TEXTS.en,
    otherLanguage: 'Українська',
    otherLanguageShort: 'УКР',
    setupTitle: 'Add your Gemini key',
    setupBody:
      'It stays in this browser and is sent only to Google. Use a key with billing on: ' +
      'Google can use free-tier audio to improve its products.',
    keyLabel: 'Gemini API key',
    saveKey: 'Save key',
    homeTitle: 'English and Ukrainian, face to face',
    homeBody:
      'Plug in the receiver and set it to Stereo. Each of you wears one mic. ' +
      'Lay this screen between you.',
    usage: 'Usage and limit',
    nearLimit: 'Close to the limit',
    limitLabel: 'Pause when spending reaches',
    noLimit: 'No limit',
    spent: 'About {amount} used so far.',
    newConversation: 'New conversation',
    removeKey: 'Remove saved key',
    micsTitle: 'Which mic is for English?',
    micsBody:
      'Say a few words into the English speaker’s mic. If the wrong one is marked English, ' +
      'tap the other. Nothing is sent to Google yet.',
    leftMic: 'Left mic',
    rightMic: 'Right mic',
    en: 'English',
    uk: 'Ukrainian',
    continue: 'Continue',
    back: 'Back',
    consentTitle: 'An AI translates this conversation',
    consentBody:
      'The mics send both your voices to Google Gemini, and the translation appears on this ' +
      'screen. The app does not record the conversation and keeps nothing after it ends.',
    consentYes: 'I agree, start',
    consentNo: 'No, thanks',
    pausedNote: 'Translation is paused',
    micsButton: 'Mics',
    end: 'End',
    finishTitle: 'Finished talking?',
    nextPerson: 'Next person',
    endConversation: 'End conversation',
    keepTalking: 'Keep talking',
    swap: 'Swap',
    done: 'Done',
    ignoreQuiet: 'Ignore quiet sounds',
    ukrainianMic: 'Ukrainian mic:',
    englishMic: 'English mic:',
    heardLanguage: 'heard {language}',
    heardNothing: 'nothing heard yet',
    levelHelp:
      'Set each line above the background noise and below that person’s voice. ' +
      'A bar is yellow while its mic is being translated.',
    off: 'Off',
    starting: 'Starting…',
    paused: 'Paused',
    connecting: 'Connecting…',
    monoNotice: 'Mono: set receiver to Stereo',
    swappedNotice: 'Mics look swapped: tap the mic button, then Swap',
    noReceiverNotice: 'Not using the DJI mics',
    monoWarning: 'Both mics sound the same. Set the receiver to Stereo.',
    noReceiverWarning:
      'Not using the DJI mics. Plug in the receiver, then go back and start again.',
    pausedTitle: 'Translation is paused',
    refusedTitle: 'Gemini refused the connection',
    limitTitle: 'Paused at the limit',
    limitDetail: 'Continue allows the same amount again.',
    showAmount: 'Show amount',
    limitAmounts: 'About {spent} used so far. Continue allows another {limit}.',
    resume: 'Resume',
    changeKey: 'Use a different key',
    micNotAllowed:
      'Safari is not allowed to use the microphone. Allow it for this site, then try again.',
    micNotFound: 'No microphone found. Plug in the receiver.',
    receiverMissing: 'The DJI receiver is not connected.',
    micDisconnected: 'The microphone was disconnected.',
    micNotBack: 'The microphone did not come back.',
    pageReloaded: 'The page was reloaded. Tap to carry on.',
    limitRaised: 'The limit is raised. Tap to carry on.',
    pinSet: 'Set an owner PIN',
    pinChange: 'Change owner PIN',
    pinLabel: 'PIN',
    pinOk: 'OK',
    pinCancel: 'Cancel',
    pinRemove: 'Remove PIN',
    pinAskTitle: 'Owner PIN',
    pinAskBody: 'Only the owner of this device can do this. Ask them to enter the PIN.',
    pinNewTitle: 'Choose an owner PIN',
    pinNewBody:
      'Use 4 to 8 digits. It will be needed to change the spending limit, continue past it, ' +
      'or remove the key.',
    pinRepeatTitle: 'Enter the PIN again',
    pinRepeatBody: 'If you forget it, clear this site’s data in Safari and add your key again.',
    pinWrong: 'That is not the PIN. Try again.',
    pinWait: 'Too many wrong tries. Wait 30 seconds.',
    pinInvalid: 'Use 4 to 8 digits.',
    pinDifferent: 'The two PINs were different. Choose again.',
  },
  uk: {
    ...PHONE_TEXTS.uk,
    otherLanguage: 'English',
    otherLanguageShort: 'ENG',
    setupTitle: 'Додайте свій ключ Gemini',
    setupBody:
      'Він зберігається в цьому браузері й надсилається лише до Google. Використовуйте ключ із ' +
      'увімкненою оплатою: аудіо з безкоштовного тарифу Google може використовувати для ' +
      'вдосконалення своїх продуктів.',
    keyLabel: 'Ключ Gemini API',
    saveKey: 'Зберегти ключ',
    homeTitle: 'Українська та англійська, віч‑на‑віч',
    homeBody:
      'Під’єднайте приймач і ввімкніть на ньому режим Stereo. Кожен із вас чіпляє один ' +
      'мікрофон. Покладіть цей екран між собою.',
    usage: 'Використання і ліміт',
    nearLimit: 'Ліміт майже досягнуто',
    limitLabel: 'Зупинити, коли витрати досягнуть',
    noLimit: 'Без обмеження',
    spent: 'Уже витрачено приблизно {amount}.',
    newConversation: 'Нова розмова',
    removeKey: 'Видалити збережений ключ',
    micsTitle: 'Який мікрофон для української?',
    micsBody:
      'Скажіть кілька слів у мікрофон того, хто говорить українською. Якщо позначено не той ' +
      'мікрофон, торкніться іншого. До Google ще нічого не надсилається.',
    leftMic: 'Лівий',
    rightMic: 'Правий',
    en: 'Англійська',
    uk: 'Українська',
    continue: 'Продовжити',
    back: 'Назад',
    consentTitle: 'Цю розмову перекладає штучний інтелект',
    consentBody:
      'Мікрофони передають голоси вас обох до Google Gemini, а переклад з’являється на цьому ' +
      'екрані. Застосунок не записує розмову й нічого не зберігає після її завершення.',
    consentYes: 'Погоджуюся, почати',
    consentNo: 'Ні, дякую',
    pausedNote: 'Переклад призупинено',
    micsButton: 'Мікрофони',
    end: 'Кінець',
    finishTitle: 'Завершили розмову?',
    nextPerson: 'Наступна людина',
    endConversation: 'Завершити розмову',
    keepTalking: 'Продовжити розмову',
    swap: 'Поміняти',
    done: 'Готово',
    ignoreQuiet: 'Не зважати на тихі звуки',
    ukrainianMic: 'Український мікрофон:',
    englishMic: 'Англійський мікрофон:',
    heardLanguage: '{language}',
    heardNothing: 'поки тиша',
    levelHelp:
      'Поставте кожну лінію вище за фоновий шум, але нижче за голос цієї людини. ' +
      'Смужка жовта, коли мова з цього мікрофона перекладається.',
    off: 'Вимкнено',
    starting: 'Запускаємо…',
    paused: 'Призупинено',
    connecting: 'З’єднуємося…',
    monoNotice: 'Моно: увімкніть на приймачі Stereo',
    swappedNotice: 'Схоже, мікрофони переплутано: торкніться мікрофона, потім «Поміняти»',
    noReceiverNotice: 'Мікрофони DJI не використовуються',
    monoWarning: 'Обидва мікрофони звучать однаково. Увімкніть на приймачі режим Stereo.',
    noReceiverWarning:
      'Мікрофони DJI не використовуються. Під’єднайте приймач, поверніться назад і почніть знову.',
    pausedTitle: 'Переклад призупинено',
    refusedTitle: 'Gemini відхилив з’єднання',
    limitTitle: 'Пауза: досягнуто ліміту',
    limitDetail: '«Продовжити» дозволить використати ще стільки само.',
    showAmount: 'Показати суму',
    limitAmounts:
      'Уже витрачено приблизно {spent}. «Продовжити» дозволить витратити ще {limit}.',
    resume: 'Відновити',
    changeKey: 'Використати інший ключ',
    micNotAllowed:
      'Safari не має доступу до мікрофона. Дозвольте його для цього сайту й спробуйте ще раз.',
    micNotFound: 'Мікрофон не знайдено. Під’єднайте приймач.',
    receiverMissing: 'Приймач DJI не під’єднано.',
    micDisconnected: 'Мікрофон від’єднався.',
    micNotBack: 'Мікрофон не відновив роботу.',
    pageReloaded: 'Сторінку перезавантажено. Торкніться, щоб продовжити.',
    limitRaised: 'Ліміт збільшено. Торкніться, щоб продовжити.',
    pinSet: 'Встановити PIN-код власника',
    pinChange: 'Змінити PIN-код власника',
    pinLabel: 'PIN-код',
    pinOk: 'OK',
    pinCancel: 'Скасувати',
    pinRemove: 'Видалити PIN-код',
    pinAskTitle: 'PIN-код власника',
    pinAskBody:
      'Це може зробити лише власник цього пристрою. Попросіть його ввести PIN-код.',
    pinNewTitle: 'Виберіть PIN-код власника',
    pinNewBody:
      'Від 4 до 8 цифр. Він знадобиться, щоб змінити ліміт витрат, продовжити після його ' +
      'досягнення або видалити ключ.',
    pinRepeatTitle: 'Введіть PIN-код ще раз',
    pinRepeatBody:
      'Якщо забудете його, видаліть дані цього сайту в Safari й додайте ключ знову.',
    pinWrong: 'Неправильний PIN-код. Спробуйте ще раз.',
    pinWait: 'Забагато неправильних спроб. Зачекайте 30 секунд.',
    pinInvalid: 'Введіть від 4 до 8 цифр.',
    pinDifferent: 'PIN-коди не збігаються. Виберіть знову.',
  },
};

let holder = 'en';

/** @returns {'en' | 'uk'} language of the person running the app */
export function getHolder() {
  return holder;
}

/** @returns {'en' | 'uk'} language of the person they are talking to */
export function getOther() {
  return holder === 'en' ? 'uk' : 'en';
}

/** The last choice on this device or, the first time, the device's own language. */
export function loadHolder() {
  const saved = localStorage.getItem(STORAGE_KEYS.holder);
  if (saved in TEXTS) {
    holder = saved;
  } else {
    holder = navigator.language.startsWith('uk') ? 'uk' : 'en';
  }
}

export function saveHolder(language) {
  holder = language;
  localStorage.setItem(STORAGE_KEYS.holder, language);
}

/**
 * @param {string} key name in TEXTS. Anything else, such as Google's own reason for refusing,
 *   is returned as it is.
 * @param {Record<string, string>} values for the {placeholders}
 * @param {'en' | 'uk'} language
 */
export function text(key, values = {}, language = holder) {
  let result = TEXTS[language][key] ?? key;
  for (const [name, value] of Object.entries(values)) result = result.replace(`{${name}}`, value);
  return result;
}

/** Fill in every element that names its text in the page. */
export function showTexts(root = document) {
  document.documentElement.lang = holder;
  for (const element of root.querySelectorAll('[data-text]')) {
    element.textContent = text(element.dataset.text);
  }
  for (const element of root.querySelectorAll('[data-label]')) {
    element.setAttribute('aria-label', text(element.dataset.label));
  }
  // For the other person to read
  for (const element of root.querySelectorAll('[data-other-text]')) {
    element.lang = getOther();
    element.textContent = text(element.dataset.otherText, {}, getOther());
  }
}
