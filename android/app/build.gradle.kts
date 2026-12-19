import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "io.github.tangfan852.poetry"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.tangfan852.poetry"
        minSdk = 24
        targetSdk = 35
        versionCode = 10
        versionName = "1.7.2"
    }

    signingConfigs {
        create("releaseSign") {
            val ksPath = System.getenv("KEYSTORE_PATH")
            if (!ksPath.isNullOrBlank() && File(ksPath).exists()) {
                storeFile = File(ksPath)
                storePassword = System.getenv("KEYSTORE_PASSWORD") ?: "poetry123456"
                keyAlias = System.getenv("KEY_ALIAS") ?: "poetry"
                keyPassword = System.getenv("KEY_PASSWORD") ?: "poetry123456"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val ksPath = System.getenv("KEYSTORE_PATH")
            signingConfig = if (!ksPath.isNullOrBlank() && File(ksPath).exists()) {
                signingConfigs.getByName("releaseSign")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    androidResources {
        noCompress += listOf("gzpart")
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.sqlite:sqlite:2.5.0")
    implementation("androidx.sqlite:sqlite-bundled:2.5.0")
}
