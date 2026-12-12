# Android push notification setup

The Android app uses Firebase Cloud Messaging (FCM) for notifications while it is in the background or closed.

1. Register the Android application ID `com.maintenance.module` in the Firebase project.
2. Download that app's `google-services.json` and place it at `android/app/google-services.json`. This file is ignored by Git.
3. Create a Firebase service account with permission to send FCM messages. Add its complete JSON as the server environment variable `FIREBASE_SERVICE_ACCOUNT_JSON` (for the deployed app, configure this in Vercel).
4. Deploy the web/API changes and rebuild the APK with `npm run android:apk`.
5. Install the rebuilt APK, sign in, and allow notification permission. The device token is then associated with the user's company account.

Repair completion sends a push to the mechanic who completed the ticket and registered devices belonging to company administrators and senior maintenance roles. The Firebase service-account JSON is server-only; never add it to the APK or commit it.
