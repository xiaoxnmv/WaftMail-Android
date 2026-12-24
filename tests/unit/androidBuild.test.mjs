import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { firebaseResources, messagingManifest } from "../../src-tauri/android/firebase.mjs";

const androidConfig = {
  project_info: { project_id: "waft-fixture", project_number: "12345678" },
  client: [{
    client_info: {
      android_client_info: { package_name: "app.waftmail.android" },
      mobilesdk_app_id: "1:12345678:android:abcdef0123456",
    },
    api_key: [{ current_key: "public-test-key-for-fixtures" }],
    oauth_client: [{ client_id: "irrelevant-client" }],
  }],
};

test("Android local build is independent of Firebase and excludes backup of the vault", () => {
  const xml = readFileSync(new URL("../../src-tauri/android/AndroidManifest.xml", import.meta.url), "utf8");
  assert.doesNotMatch(xml, /firebase|MessagingService/i);
  assert.match(xml, /android:allowBackup="false"/);
  assert.match(xml, /POST_NOTIFICATIONS/);
  assert.doesNotMatch(xml, /READ_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE/);
  assert.match(messagingManifest, /firebase_messaging_auto_init_enabled" android:value="false"/);
  assert.match(messagingManifest, /WaftMessagingService" android:exported="false"/);
});

test("FCM resources only include the selected Android client and reject admin keys", () => {
  const resources = firebaseResources(androidConfig);
  assert.match(resources, /gcm_defaultSenderId/);
  assert.match(resources, /1:12345678:android:abcdef0123456/);
  assert.doesNotMatch(resources, /irrelevant-client/);
  for (const bad of [
    {}, { ...androidConfig, private_key: "not-an-app-config" },
    { ...androidConfig, type: "service_account" },
    { ...androidConfig, client: [] },
    { ...androidConfig, project_info: { ...androidConfig.project_info, project_id: "bad</string>" } },
    { ...androidConfig, project_info: { ...androidConfig.project_info, project_number: "123" } },
  ]) assert.throws(() => firebaseResources(bad), /google-services/);
});
