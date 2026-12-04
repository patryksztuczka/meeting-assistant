import type { JsonValue } from "./scripted-http.ts";

export const mailbox = "3f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";

export const teamsJoinUrl =
  "https://teams.microsoft.com/l/meetup-join/19%3ameeting_NjE4ZTA1YjItMzY0ZC00MTE0LWE1NDctNTk0ZjYyMDRhZmVi%40thread.v2/0?context=%7b%22Tid%22%3a%228e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b%22%2c%22Oid%22%3a%223f2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d%22%7d";

export const teamsShortUrl = "https://teams.microsoft.com/meet/2385551234567?p=AbCdEfGh123456";

export const meetUrl = "https://meet.google.com/abc-defg-hij";

const NEVER = "0001-01-01T00:00:00Z";

export type Fields = Readonly<Record<string, JsonValue>>;

export const graphEvent = (fields: Fields = {}) =>
  ({
    "@odata.etag": 'W/"IiLKjG2I7E+Xv0+ys6MD0wAEd5/kNQ=="',
    id: "AAMkAGVmMDEzMTM4LTZmYWUtNDdkNC1hMDZiLTU1OGY5OTZhYmY4OABGAAAAAAAiQ8W967B7TKBjgx9rVEURBwAiIsqMbYjsT5e-T7KzowPTAAAAAAENAAAiIsqMbYjsT5e-T7KzowPTAAAa_WKzAAA=",
    createdDateTime: "2026-12-01T08:00:00.1234567Z",
    lastModifiedDateTime: "2026-12-02T09:15:30.7654321Z",
    changeKey: "IiLKjG2I7E+Xv0+ys6MD0wAEd5/kNQ==",
    originalStartTimeZone: "Central European Standard Time",
    originalEndTimeZone: "Central European Standard Time",
    iCalUId:
      "040000008200E00074C5B7101A82E00800000000D3D70B8A6A17D70100000000000000001000000074665914A06C3F49BB4B7D7EEE4304DA",
    reminderMinutesBeforeStart: 15,
    isReminderOn: true,
    hasAttachments: false,
    subject: "Sprint planning",
    bodyPreview: "Plan the next sprint",
    importance: "normal",
    sensitivity: "normal",
    isAllDay: false,
    isCancelled: false,
    isOrganizer: false,
    responseRequested: true,
    seriesMasterId: null,
    showAs: "busy",
    type: "singleInstance",
    webLink: "https://outlook.office365.com/owa/?itemid=AAMkAGVm&exvsurl=1&path=/calendar/item",
    onlineMeetingUrl: null,
    isOnlineMeeting: false,
    onlineMeetingProvider: "unknown",
    responseStatus: { response: "notResponded", time: NEVER },
    body: { contentType: "text", content: "Plan the next sprint" },
    start: { dateTime: "2026-12-07T09:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-07T10:00:00.0000000", timeZone: "UTC" },
    location: {
      displayName: "",
      locationType: "default",
      uniqueIdType: "unknown",
      address: {},
      coordinates: {},
    },
    locations: [],
    recurrence: null,
    attendees: [
      {
        type: "required",
        status: { response: "accepted", time: "2026-12-01T10:00:00Z" },
        emailAddress: { name: "Ben Example", address: "Ben@Contoso.com" },
      },
      {
        type: "optional",
        status: { response: "none", time: NEVER },
        emailAddress: { name: "Cara Example", address: "cara@contoso.com" },
      },
    ],
    organizer: { emailAddress: { name: "Ana Example", address: "Ana@Contoso.com" } },
    onlineMeeting: null,
    ...fields,
  }) satisfies Fields;

export const teamsMeeting = graphEvent({
  subject: "Teams sync",
  isOrganizer: true,
  isOnlineMeeting: true,
  onlineMeetingProvider: "teamsForBusiness",
  responseStatus: { response: "organizer", time: NEVER },
  body: {
    contentType: "html",
    content: `<html><body><div>Agenda</div><a href="${teamsJoinUrl.replace(/&/g, "&amp;")}">Join the meeting now</a></body></html>`,
  },
  onlineMeeting: { joinUrl: teamsJoinUrl },
});

export const googleMeetInvite = graphEvent({
  id: "AAMkAGMeetInvite",
  subject: "Partner review",
  responseStatus: { response: "accepted", time: "2026-12-01T12:30:00Z" },
  organizer: { emailAddress: { name: "Gail Partner", address: "gail@partner.example" } },
  location: { displayName: meetUrl, locationType: "default", uniqueIdType: "unknown" },
  body: {
    contentType: "text",
    content: `Partner review\r\nJoin with Google Meet: ${meetUrl}\r\nOr dial: (US) +1 555-0100 PIN: 123456789#\r\nMore phone numbers: https://tel.meet/abc-defg-hij?pin=123456789.`,
  },
});

export const shortTeamsLinkInBody = graphEvent({
  id: "AAMkAGShortTeams",
  body: {
    contentType: "text",
    content: `Microsoft Teams meeting\r\nJoin: <${teamsShortUrl}>\r\nMeeting ID: 238 555 123 456 7`,
  },
});

export const privateEvent = graphEvent({
  id: "AAMkAGPrivate",
  subject: "Doctor",
  sensitivity: "private",
});

export const cancelledEvent = graphEvent({
  id: "AAMkAGCancelled",
  subject: "Canceled: Sprint planning",
  isCancelled: true,
});

export const seriesMasterId = "AAMkAGSeriesMaster=";

export const occurrence = graphEvent({
  id: "AAMkAGOccurrence1=",
  type: "occurrence",
  seriesMasterId,
  iCalUId: "040000008200E00074C5B7101A82E008074E0C09000000000000000000000000000000001",
  start: { dateTime: "2026-12-08T09:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-12-08T09:15:00.0000000", timeZone: "UTC" },
});

export const exception = graphEvent({
  id: "AAMkAGException2=",
  type: "exception",
  seriesMasterId,
  iCalUId: "040000008200E00074C5B7101A82E008074E0C0A000000000000000000000000000000002",
  start: { dateTime: "2026-12-09T13:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-12-09T13:15:00.0000000", timeZone: "UTC" },
});

export const seriesMaster = graphEvent({
  id: seriesMasterId,
  type: "seriesMaster",
  recurrence: {
    pattern: { type: "daily", interval: 1 },
    range: { type: "noEnd", startDate: "2026-12-07" },
  },
});

export const removed = (id: string) =>
  ({
    "@odata.type": "#microsoft.graph.event",
    id,
    "@removed": { reason: "deleted" },
  }) satisfies Fields;
