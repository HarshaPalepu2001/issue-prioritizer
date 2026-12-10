plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
val technicianUrl = providers.gradleProperty("FIELD_TRIP_URL").orElse("").get()
android {
    namespace = "com.fieldtrip.technician"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.fieldtrip.technician"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "TECHNICIAN_URL", "\"${technicianUrl.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    }
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isReturnDefaultValues = true }
}
dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

val wrapperTestAssets = layout.buildDirectory.dir("generated/wrapperTestAssets")
val prepareWrapperTestPage by tasks.registering(Exec::class) {
    workingDir(rootProject.projectDir.parentFile)
    commandLine("node", "android/scripts/prepare-test-page.mjs", wrapperTestAssets.get().asFile.absolutePath)
    inputs.file(rootProject.file("../src/technician-page.js"))
    outputs.dir(wrapperTestAssets)
}
android.sourceSets.getByName("androidTest").assets.srcDir(wrapperTestAssets)
tasks.configureEach { if (name.contains("AndroidTest")) dependsOn(prepareWrapperTestPage) }
