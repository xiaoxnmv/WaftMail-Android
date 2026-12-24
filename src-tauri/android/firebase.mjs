// Keep service-account credentials and unrelated clients out of generated Android resources.
export function firebaseResources(config) {
  const client = config.client?.find((item) =>
    item.client_info?.android_client_info?.package_name === "app.waftmail.android");
  const project = config.project_info;
  const app = client?.client_info?.mobilesdk_app_id;
  const key = client?.api_key?.[0]?.current_key;
  if (config.private_key || config.type === "service_account" ||
      !/^[0-9]+$/.test(project?.project_number ?? "") ||
      !/^[a-z][a-z0-9-]{3,61}$/.test(project?.project_id ?? "") ||
      !/^1:\d+:android:[0-9a-f]+$/i.test(app ?? "") ||
      app.split(":")[1] !== project.project_number ||
      !/^[a-zA-Z0-9_-]{20,128}$/.test(key ?? "")) {
    throw new Error("Expected an Android google-services.json for app.waftmail.android");
  }
  return [
    "<resources>",
    ...Object.entries({
      google_app_id: app, gcm_defaultSenderId: project.project_number,
      project_id: project.project_id, google_api_key: key,
    }).map(([name, value]) => '    <string name="' + name + '" translatable="false">' + value + "</string>"),
    "</resources>",
    "",
  ].join("\n");
}

export const messagingManifest = `        <meta-data android:name="firebase_messaging_installation_id_enabled" android:value="true" />
        <meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />
        <meta-data android:name="firebase_analytics_collection_enabled" android:value="false" />
        <service android:name=".WaftMessagingService" android:exported="false">
            <intent-filter>
                <action android:name="com.google.firebase.MESSAGING_EVENT" />
            </intent-filter>
        </service>`;
