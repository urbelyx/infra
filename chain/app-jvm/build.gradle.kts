// Сетевой слой приложения (android/core/network) как обычный JVM-проект: те же файлы, без Android SDK.
// SessionVault хранит ключ в Android Keystore — здесь не нужен.
plugins { kotlin("jvm") version "2.0.21" }

val network = file("${property("androidDir")}/core/network/src")

kotlin { jvmToolchain(JavaVersion.current().majorVersion.toInt()) }
sourceSets {
    main { kotlin.setSrcDirs(listOf(network.resolve("main/java"))); kotlin.exclude("**/SessionVault.kt") }
    test { kotlin.setSrcDirs(listOf(network.resolve("test/java"))) }
}
dependencies {
    implementation("org.json:json:20240303")
    testImplementation("junit:junit:4.13.2")
}
layout.buildDirectory = file(System.getProperty("java.io.tmpdir")).resolve("chain-app-build")
tasks.test { useJUnit(); testLogging { showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL } }
