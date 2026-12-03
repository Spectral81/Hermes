package mx.edu.uteq.hermes.wear

import android.app.Application
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import mx.edu.uteq.hermes.wear.data.ApiClient
import mx.edu.uteq.hermes.wear.data.ApiError
import mx.edu.uteq.hermes.wear.data.ApiException
import mx.edu.uteq.hermes.wear.data.SecureStore

class HermesApp : Application() {
    override fun onCreate() {
        super.onCreate()
        val request = PeriodicWorkRequestBuilder<RevocationWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(this)
            .enqueueUniquePeriodicWork("hermes-revocation-check", ExistingPeriodicWorkPolicy.KEEP, request)
    }
}

/** Revisa periódicamente que el reloj siga vinculado; si fue revocado, borra los datos locales. */
class RevocationWorker(context: android.content.Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val store = SecureStore(applicationContext)
        val session = store.session() ?: return Result.success()
        return try {
            val info = ApiClient().me(session.credential)
            store.updateName(info.displayName)
            Result.success()
        } catch (e: ApiException) {
            if (e.kind == ApiError.REVOKED) {
                store.wipe()
                Result.success()
            } else {
                Result.retry()
            }
        }
    }
}
