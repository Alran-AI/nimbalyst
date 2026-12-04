package com.alran.app.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverters

@Database(
    entities = [
        ProjectEntity::class,
        SessionEntity::class,
        MessageEntity::class,
        QueuedPromptEntity::class,
        SyncStateEntity::class,
        IndexRowRevisionEntity::class,
        IndexReplicationCursorEntity::class,
        IndexBootstrapSeenEntity::class,
        IndexBootstrapFinalizationEntity::class,
    ],
    version = AlranDatabase.VERSION,
    // Schemas are committed under app/schemas and are what the migration
    // tests open. Committed files are also what keeps the Debug and Release
    // KSP runs from racing to create the same file ("Empty schema file").
    exportSchema = true
)
@TypeConverters(PendingExecutionConverter::class)
abstract class AlranDatabase : RoomDatabase() {
    abstract fun projectDao(): ProjectDao
    abstract fun sessionDao(): SessionDao
    abstract fun messageDao(): MessageDao
    abstract fun queuedPromptDao(): QueuedPromptDao
    abstract fun syncStateDao(): SyncStateDao
    abstract fun indexReplicationDao(): IndexReplicationDao

    companion object {
        const val VERSION = 7
        const val DATABASE_NAME = "alran-android.db"

        @Volatile
        private var instance: AlranDatabase? = null

        @androidx.annotation.VisibleForTesting
        internal fun resetInstanceForTest() {
            instance = null
        }

        fun getInstance(context: Context): AlranDatabase {
            return instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    AlranDatabase::class.java,
                    DATABASE_NAME
                )
                    .addMigrations(*AlranMigrations.ALL)
                    // No seed data: a new install starts empty. Demo content for
                    // screenshots lives in the debug-only screenshots package.
                    .build()
                    .also { instance = it }
            }
        }
    }
}
