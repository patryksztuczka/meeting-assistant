import type { Page } from "playwright";

import { googleMeetPage } from "./google-meet.page.ts";
import type { MeetingPage } from "./meeting-page.ts";

export const fakeMeetingPage = (page: Page, url: string, notetakerName: string): MeetingPage =>
  googleMeetPage(page, { url, notetakerName, onGoogleMeet: false }, "fake");
