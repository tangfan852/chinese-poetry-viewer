package io.github.tangfan852.poetry

import android.net.Uri
import android.webkit.WebResourceResponse
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.random.Random

class PoetryApiServer(dbFile: File) : AutoCloseable {

    private val lock = Any()
    private val conn: SQLiteConnection = BundledSQLiteDriver().open(dbFile.absolutePath)

    private val overviewJson: String
    private val overviewObj: JSONObject
    private val totalPrimary: Int
    private val totalAll: Int
    private val maxPoemId: Int
    private val anthologyIds: IntArray
    private val shiFeaturedIds: IntArray
    private val ciCoreIds: IntArray
    private val ciHuajianIds: IntArray
    private val collectionRanges: Map<String, Pair<Int, Int>>
    private val collectionCountMap: Map<String, Int>
    private val dynastyCountMap: Map<String, Int>

    init {
        withStmt("PRAGMA query_only = ON") { it.step() }

        overviewJson = querySingleText("SELECT value FROM meta_stats WHERE key = 'overview'") ?: "{}"
        overviewObj = JSONObject(overviewJson)
        totalPrimary = overviewObj.optInt("totalPrimary", 0)
        totalAll = overviewObj.optInt("totalAll", 0)
        maxPoemId = overviewObj.optInt("maxPoemId", 0)

        val anthStr = querySingleText("SELECT value FROM meta_stats WHERE key = 'anthology_ids'") ?: "[]"
        val anthArr = JSONArray(anthStr)
        anthologyIds = IntArray(anthArr.length()) { i -> anthArr.getInt(i) }

        val colMap = HashMap<String, Int>()
        val colsArr = overviewObj.optJSONArray("collections") ?: JSONArray()
        for (i in 0 until colsArr.length()) {
            val o = colsArr.getJSONObject(i)
            colMap[o.getString("name")] = o.getInt("count")
        }
        collectionCountMap = colMap

        val dynMap = HashMap<String, Int>()
        val dynsArr = overviewObj.optJSONArray("dynasties") ?: JSONArray()
        for (i in 0 until dynsArr.length()) {
            val o = dynsArr.getJSONObject(i)
            dynMap[o.getString("name")] = o.getInt("count")
        }
        dynastyCountMap = dynMap

        shiFeaturedIds = queryIntList(
            """
            SELECT id FROM poems
            WHERE collection IN ('唐诗三百首', '水墨唐诗', '曹操诗集', '诗经')
              AND LENGTH(paragraphs_s) <= 2400
            """.trimIndent()
        )
        ciCoreIds = queryIntList(
            """
            SELECT id FROM poems
            WHERE collection IN ('宋词三百首', '南唐二主词', '纳兰性德')
              AND LENGTH(paragraphs_s) <= 2400
            """.trimIndent()
        )
        ciHuajianIds = queryIntList(
            """
            SELECT id FROM poems
            WHERE collection = '花间集'
              AND LENGTH(paragraphs_s) <= 2400
            """.trimIndent()
        )

        val ranges = HashMap<String, Pair<Int, Int>>()
        withStmt(
            """
            SELECT collection, MIN(id), MAX(id)
            FROM poems
            WHERE collection IN ('全唐诗', '全宋诗', '全宋词')
            GROUP BY collection
            """.trimIndent()
        ) { stmt ->
            while (stmt.step()) {
                ranges[stmt.getText(0)] = Pair(stmt.getLong(1).toInt(), stmt.getLong(2).toInt())
            }
        }
        collectionRanges = ranges
    }

    fun handle(uri: Uri): WebResourceResponse {
        val startNs = System.nanoTime()
        val path = uri.path ?: "/"
        return try {
            synchronized(lock) {
                when {
                    path == "/api/stats" -> jsonResponse(200, overviewJson)
                    path == "/api/recommend" -> handleRecommend(uri)
                    path == "/api/search" -> handleSearch(uri, startNs)
                    path.startsWith("/api/poems/") -> {
                        val idStr = path.removePrefix("/api/poems/")
                        val id = idStr.toIntOrNull()
                        if (id == null) {
                            jsonError(400, "Invalid poem ID")
                        } else {
                            handlePoemById(id)
                        }
                    }
                    path == "/api/random" -> handleRandom(uri)
                    path == "/api/authors" -> handleAuthors(uri, startNs)
                    else -> jsonError(404, "API route not found")
                }
            }
        } catch (e: Exception) {
            jsonError(500, e.message ?: "Internal error")
        }
    }

    private fun handleRecommend(uri: Uri): WebResourceResponse {
        val genreParam = uri.getQueryParameter("genre") ?: "any"
        val genre = if (genreParam == "shi" || genreParam == "ci") genreParam else "any"
        val pool = if (uri.getQueryParameter("pool") == "all") "all" else "featured"
        val excludeRaw = uri.getQueryParameter("exclude") ?: ""
        val excludeSet = HashSet<Int>()
        if (excludeRaw.isNotBlank()) {
            excludeRaw.split(',').take(40).forEach { token ->
                token.trim().toIntOrNull()?.let { if (it > 0) excludeSet.add(it) }
            }
        }

        val pickedGenre = if (genre == "any") {
            if (Random.nextBoolean()) "shi" else "ci"
        } else {
            genre
        }

        var row: PoemRow? = null
        if (pool == "all") {
            row = if (pickedGenre == "shi") {
                pickFromRange(if (Random.nextBoolean()) "全唐诗" else "全宋诗", excludeSet)
            } else {
                pickFromRange("全宋词", excludeSet)
            }
        } else {
            if (pickedGenre == "shi") {
                val id = pickFromArray(shiFeaturedIds, excludeSet)
                if (id > 0) row = getPoemById(id)
            } else {
                val useHuajian = Random.nextDouble() < 0.25 && ciHuajianIds.isNotEmpty()
                var id = pickFromArray(if (useHuajian) ciHuajianIds else ciCoreIds, excludeSet)
                if (id <= 0) id = pickFromArray(ciCoreIds, excludeSet)
                if (id > 0) row = getPoemById(id)
            }
        }

        if (row == null && anthologyIds.isNotEmpty()) {
            val fallbackId = pickFromArray(anthologyIds, excludeSet)
            if (fallbackId > 0) row = getPoemById(fallbackId)
        }

        if (row == null) {
            return jsonError(404, "No recommendation available")
        }

        val isCi = pickedGenre == "ci" ||
            row.rhythmic.isNotEmpty() ||
            CI_COLLECTIONS.contains(row.collection)

        val payload = buildPoemDetailJson(row)
        payload.put("genre", if (isCi) "ci" else "shi")
        payload.put("genreLabel", if (isCi) "词" else "诗")
        payload.put("pool", pool)
        return jsonResponse(200, payload.toString())
    }

    private fun handlePoemById(id: Int): WebResourceResponse {
        val row = getPoemById(id) ?: return jsonError(404, "Poem not found")
        return jsonResponse(200, buildPoemDetailJson(row).toString())
    }

    private fun handleRandom(uri: Uri): WebResourceResponse {
        val mode = uri.getQueryParameter("mode") ?: "featured"
        val collection = (uri.getQueryParameter("collection") ?: "").trim()
        val dynasty = (uri.getQueryParameter("dynasty") ?: "").trim()
        var row: PoemRow? = null

        if (collection.isNotEmpty() || dynasty.isNotEmpty()) {
            val conds = ArrayList<String>()
            val args = ArrayList<Any>()
            if (collection.isEmpty()) conds.add("p.is_duplicate_edition = 0")
            if (collection.isNotEmpty()) {
                conds.add("p.collection = ?")
                args.add(collection)
            }
            if (dynasty.isNotEmpty()) {
                conds.add("p.dynasty = ?")
                args.add(dynasty)
            }
            val whereSql = conds.joinToString(" AND ")
            val cnt = queryCount("SELECT COUNT(*) FROM poems p WHERE $whereSql", args)
            if (cnt > 0) {
                val off = Random.nextInt(min(cnt, 50000))
                val qArgs = ArrayList<Any>(args)
                qArgs.add(off.toLong())
                withBoundStmt("SELECT $POEM_COLS FROM poems p WHERE $whereSql LIMIT 1 OFFSET ?", qArgs) { stmt ->
                    if (stmt.step()) row = readPoemRow(stmt)
                }
            }
        } else if (mode != "all" && anthologyIds.isNotEmpty()) {
            val randId = anthologyIds[Random.nextInt(anthologyIds.size)]
            row = getPoemById(randId)
        }

        if (row == null && maxPoemId > 0) {
            val probe = Random.nextInt(maxPoemId) + 1
            withStmt("SELECT $POEM_COLS FROM poems p WHERE p.id >= ? AND p.is_duplicate_edition = 0 LIMIT 1") { stmt ->
                stmt.bindLong(1, probe.toLong())
                if (stmt.step()) row = readPoemRow(stmt)
            }
            if (row == null) {
                withStmt("SELECT $POEM_COLS FROM poems p WHERE p.is_duplicate_edition = 0 LIMIT 1") { stmt ->
                    if (stmt.step()) row = readPoemRow(stmt)
                }
            }
        }

        val finalRow = row ?: return jsonError(404, "No poems available")
        return jsonResponse(200, buildPoemDetailJson(finalRow).toString())
    }

    private fun handleSearch(uri: Uri, startNs: Long): WebResourceResponse {
        val q = (uri.getQueryParameter("q") ?: "").trim()
        val scope = uri.getQueryParameter("scope") ?: "all"
        val collection = (uri.getQueryParameter("collection") ?: "").trim()
        val dynasty = (uri.getQueryParameter("dynasty") ?: "").trim()
        val author = (uri.getQueryParameter("author") ?: "").trim()
        val rhythmic = (uri.getQueryParameter("rhythmic") ?: "").trim()
        val includeEditions = uri.getQueryParameter("include_editions") == "1"
        val page = max(1, uri.getQueryParameter("page")?.toIntOrNull() ?: 1)
        val pageSize = min(50, max(1, uri.getQueryParameter("pageSize")?.toIntOrNull() ?: 20))
        val offset = (page - 1) * pageSize

        val dedupOnly = collection.isEmpty() && !includeEditions
        val conds = ArrayList<String>()
        val params = ArrayList<Any>()

        if (dedupOnly) conds.add("p.is_duplicate_edition = 0")
        if (collection.isNotEmpty()) {
            conds.add("p.collection = ?")
            params.add(collection)
        }
        if (dynasty.isNotEmpty()) {
            conds.add("p.dynasty = ?")
            params.add(dynasty)
        }
        if (author.isNotEmpty()) {
            conds.add("p.author_s = ?")
            params.add(author)
        }
        if (rhythmic.isNotEmpty()) {
            conds.add("p.rhythmic_s = ?")
            params.add(rhythmic)
        }

        val itemsArr = JSONArray()
        var total = 0
        var totalCapped = false
        val highlightArr = JSONArray()

        if (q.isNotEmpty()) {
            val fts = buildFtsQuery(q, scope)
            if (fts.matchExpr.isEmpty()) {
                val emptyRes = JSONObject()
                    .put("items", itemsArr)
                    .put("total", 0)
                    .put("totalCapped", false)
                    .put("page", page)
                    .put("pageSize", pageSize)
                    .put("highlightTerms", highlightArr)
                    .put("authorBio", JSONObject.NULL)
                    .put("elapsedMs", elapsedMs(startNs))
                return jsonResponse(200, emptyRes.toString())
            }

            fts.terms.forEach { highlightArr.put(it) }
            val allConds = ArrayList<String>(conds.size + 1)
            allConds.add("poems_fts MATCH ?")
            allConds.addAll(conds)
            val whereClause = allConds.joinToString(" AND ")

            val ftsParams = ArrayList<Any>(params.size + 1)
            ftsParams.add(fts.matchExpr)
            ftsParams.addAll(params)

            val orderClause = if (fts.isSingleChar) "" else "ORDER BY bm25(poems_fts, 10.0, 8.0, 6.0, 1.0)"
            val sql = """
                SELECT $POEM_COLS
                FROM poems_fts
                JOIN poems p ON p.id = poems_fts.rowid
                WHERE $whereClause
                $orderClause
                LIMIT ? OFFSET ?
            """.trimIndent()

            val listArgs = ArrayList<Any>(ftsParams)
            listArgs.add(pageSize.toLong())
            listArgs.add(offset.toLong())

            withBoundStmt(sql, listArgs) { stmt ->
                while (stmt.step()) {
                    itemsArr.put(poemRowToJson(readPoemRow(stmt)))
                }
            }

            val countSql = """
                SELECT COUNT(*) FROM (
                    SELECT 1
                    FROM poems_fts
                    JOIN poems p ON p.id = poems_fts.rowid
                    WHERE $whereClause
                    LIMIT 10001
                )
            """.trimIndent()
            val rawCount = queryCount(countSql, ftsParams)
            if (rawCount > 10000) {
                total = 10000
                totalCapped = true
            } else {
                total = rawCount
            }
        } else {
            val whereSql = if (conds.isNotEmpty()) "WHERE ${conds.joinToString(" AND ")}" else ""
            val sql = "SELECT $POEM_COLS FROM poems p $whereSql ORDER BY p.id ASC LIMIT ? OFFSET ?"
            val listArgs = ArrayList<Any>(params)
            listArgs.add(pageSize.toLong())
            listArgs.add(offset.toLong())

            withBoundStmt(sql, listArgs) { stmt ->
                while (stmt.step()) {
                    itemsArr.put(poemRowToJson(readPoemRow(stmt)))
                }
            }

            total = when {
                collection.isEmpty() && dynasty.isEmpty() && author.isEmpty() && rhythmic.isEmpty() ->
                    if (dedupOnly) totalPrimary else totalAll
                collection.isNotEmpty() && dynasty.isEmpty() && author.isEmpty() && rhythmic.isEmpty() && collectionCountMap.containsKey(collection) ->
                    collectionCountMap[collection] ?: 0
                collection.isEmpty() && dynasty.isNotEmpty() && author.isEmpty() && rhythmic.isEmpty() && dedupOnly && dynastyCountMap.containsKey(dynasty) ->
                    dynastyCountMap[dynasty] ?: 0
                else -> queryCount("SELECT COUNT(*) FROM poems p $whereSql", params)
            }
        }

        val authorBioObj = if (author.isNotEmpty()) findBestAuthorBio(author, dynasty) else null

        val result = JSONObject()
            .put("items", itemsArr)
            .put("total", total)
            .put("totalCapped", totalCapped)
            .put("page", page)
            .put("pageSize", pageSize)
            .put("highlightTerms", highlightArr)
            .put("authorBio", authorBioObj ?: JSONObject.NULL)
            .put("elapsedMs", elapsedMs(startNs))

        return jsonResponse(200, result.toString())
    }

    private fun handleAuthors(uri: Uri, startNs: Long): WebResourceResponse {
        val q = (uri.getQueryParameter("q") ?: "").trim()
        val dynasty = (uri.getQueryParameter("dynasty") ?: "").trim()
        val hasBioOnly = uri.getQueryParameter("has_bio") == "1"
        val page = max(1, uri.getQueryParameter("page")?.toIntOrNull() ?: 1)
        val pageSize = min(60, max(1, uri.getQueryParameter("pageSize")?.toIntOrNull() ?: 36))
        val offset = (page - 1) * pageSize

        val conds = ArrayList<String>()
        val params = ArrayList<Any>()
        conds.add("poem_count > 0")
        if (q.isNotEmpty()) {
            conds.add("name_s LIKE ?")
            params.add("%$q%")
        }
        if (dynasty.isNotEmpty()) {
            conds.add("dynasty = ?")
            params.add(dynasty)
        }
        if (hasBioOnly) {
            conds.add("bio_s != ''")
        }

        val whereSql = conds.joinToString(" AND ")
        val listArgs = ArrayList<Any>(params)
        listArgs.add(pageSize.toLong())
        listArgs.add(offset.toLong())

        val items = JSONArray()
        withBoundStmt(
            "SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE $whereSql ORDER BY poem_count DESC LIMIT ? OFFSET ?",
            listArgs
        ) { stmt ->
            while (stmt.step()) {
                val name = stmt.getText(0)
                val dyn = stmt.getText(1)
                val cleanBio = dedupBioText(stmt.getText(2))
                val cnt = stmt.getLong(3).toInt()
                items.put(
                    JSONObject()
                        .put("name", name)
                        .put("nameKey", name)
                        .put("dynasty", dyn)
                        .put("dynastyKey", dyn)
                        .put("bio", cleanBio)
                        .put("poemCount", cnt)
                )
            }
        }

        val total = queryCount("SELECT COUNT(*) FROM authors WHERE $whereSql", params)
        val res = JSONObject()
            .put("items", items)
            .put("total", total)
            .put("page", page)
            .put("pageSize", pageSize)
            .put("elapsedMs", elapsedMs(startNs))

        return jsonResponse(200, res.toString())
    }

    private fun buildPoemDetailJson(row: PoemRow): JSONObject {
        val poemObj = poemRowToJson(row)
        if (poemObj.optString("prologue").isEmpty()) {
            withStmt(
                """
                SELECT prologue_s FROM poems
                WHERE collection = '水墨唐诗' AND author_s = ? AND title_s = ? AND prologue_s != ''
                LIMIT 1
                """.trimIndent()
            ) { stmt ->
                stmt.bindText(1, row.author)
                stmt.bindText(2, row.title)
                if (stmt.step()) {
                    val extra = stmt.getText(0)
                    if (extra.isNotEmpty()) poemObj.put("prologue", extra)
                }
            }
        }

        val authorBio = findBestAuthorBio(row.author, row.dynasty)
        val relatedArr = JSONArray()
        if (row.author.isNotEmpty() && row.author != "佚名" && row.author != "无名氏") {
            withStmt(
                """
                SELECT id, title_s, author_s, dynasty, collection, rhythmic_s, preview_s
                FROM poems
                WHERE author_s = ? AND is_duplicate_edition = 0 AND id != ?
                LIMIT 6
                """.trimIndent()
            ) { stmt ->
                stmt.bindText(1, row.author)
                stmt.bindLong(2, row.id.toLong())
                while (stmt.step()) {
                    relatedArr.put(
                        JSONObject()
                            .put("id", stmt.getLong(0).toInt())
                            .put("title", stmt.getText(1))
                            .put("author", stmt.getText(2))
                            .put("dynasty", stmt.getText(3))
                            .put("collection", stmt.getText(4))
                            .put("rhythmic", stmt.getText(5))
                            .put("preview", stmt.getText(6))
                    )
                }
            }
        }

        return JSONObject()
            .put("poem", poemObj)
            .put("authorBio", authorBio ?: JSONObject.NULL)
            .put("relatedPoems", relatedArr)
    }

    private fun findBestAuthorBio(authorSimp: String, preferredDynasty: String): JSONObject? {
        if (authorSimp.isEmpty() || authorSimp == "佚名" || authorSimp == "无名氏") return null
        data class BioEntry(val name: String, val dynasty: String, val bio: String, val count: Int)
        val list = ArrayList<BioEntry>()
        withStmt("SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE name_s = ? ORDER BY poem_count DESC LIMIT 5") { stmt ->
            stmt.bindText(1, authorSimp)
            while (stmt.step()) {
                list.add(
                    BioEntry(
                        name = stmt.getText(0),
                        dynasty = stmt.getText(1),
                        bio = dedupBioText(stmt.getText(2)),
                        count = stmt.getLong(3).toInt()
                    )
                )
            }
        }
        if (list.isEmpty()) return null
        list.sortWith { a, b ->
            when {
                a.dynasty == preferredDynasty && b.dynasty != preferredDynasty -> -1
                b.dynasty == preferredDynasty && a.dynasty != preferredDynasty -> 1
                else -> b.count.compareTo(a.count)
            }
        }
        val chosen = list.firstOrNull { it.bio.isNotEmpty() } ?: list[0]
        return JSONObject()
            .put("name", chosen.name)
            .put("nameKey", chosen.name)
            .put("dynasty", chosen.dynasty)
            .put("bio", chosen.bio)
            .put("poemCount", chosen.count)
    }

    private fun getPoemById(id: Int): PoemRow? {
        var row: PoemRow? = null
        withStmt("SELECT $POEM_COLS FROM poems p WHERE p.id = ?") { stmt ->
            stmt.bindLong(1, id.toLong())
            if (stmt.step()) row = readPoemRow(stmt)
        }
        return row
    }

    private fun pickFromArray(arr: IntArray, exclude: Set<Int>): Int {
        if (arr.isEmpty()) return -1
        if (exclude.isNotEmpty()) {
            for (attempt in 0 until 8) {
                val candidate = arr[Random.nextInt(arr.size)]
                if (!exclude.contains(candidate)) return candidate
            }
        }
        return arr[Random.nextInt(arr.size)]
    }

    private fun pickFromRange(collection: String, exclude: Set<Int>): PoemRow? {
        val range = collectionRanges[collection] ?: return null
        val span = range.second - range.first + 1
        if (span <= 0) return null
        for (attempt in 0 until 5) {
            val probe = range.first + Random.nextInt(span)
            var candidate: PoemRow? = null
            withStmt("SELECT $POEM_COLS FROM poems p WHERE p.collection = ? AND p.id >= ? LIMIT 1") { stmt ->
                stmt.bindText(1, collection)
                stmt.bindLong(2, probe.toLong())
                if (stmt.step()) candidate = readPoemRow(stmt)
            }
            if (candidate != null && (!exclude.contains(candidate!!.id) || attempt == 4)) {
                return candidate
            }
        }
        return null
    }

    private fun readPoemRow(stmt: SQLiteStatement): PoemRow {
        return PoemRow(
            id = stmt.getLong(0).toInt(),
            collection = stmt.getText(1),
            dynasty = stmt.getText(2),
            title = stmt.getText(3),
            author = stmt.getText(4),
            rhythmic = stmt.getText(5),
            section = stmt.getText(6),
            paragraphsJson = stmt.getText(7),
            notesJson = stmt.getText(8),
            prologue = stmt.getText(9),
            tagsJson = stmt.getText(10),
            preview = stmt.getText(11),
            isDuplicate = stmt.getLong(12) != 0L
        )
    }

    private fun poemRowToJson(row: PoemRow): JSONObject {
        return JSONObject()
            .put("id", row.id)
            .put("collection", row.collection)
            .put("collectionKey", row.collection)
            .put("dynasty", row.dynasty)
            .put("dynastyKey", row.dynasty)
            .put("title", row.title)
            .put("author", row.author)
            .put("authorKey", row.author)
            .put("rhythmic", row.rhythmic)
            .put("rhythmicKey", row.rhythmic)
            .put("section", row.section)
            .put("paragraphs", safeJsonArray(row.paragraphsJson))
            .put("notes", safeJsonArray(row.notesJson))
            .put("prologue", row.prologue)
            .put("tags", safeJsonArray(row.tagsJson))
            .put("preview", row.preview)
            .put("isDuplicateEdition", row.isDuplicate)
    }

    private fun safeJsonArray(raw: String): JSONArray {
        if (raw.isEmpty()) return JSONArray()
        return try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
    }

    private fun querySingleText(sql: String): String? {
        return withStmt(sql) { stmt ->
            if (stmt.step()) stmt.getText(0) else null
        }
    }

    private fun queryIntList(sql: String): IntArray {
        val list = ArrayList<Int>()
        withStmt(sql) { stmt ->
            while (stmt.step()) {
                list.add(stmt.getLong(0).toInt())
            }
        }
        return list.toIntArray()
    }

    private fun queryCount(sql: String, args: List<Any>): Int {
        return withBoundStmt(sql, args) { stmt ->
            if (stmt.step()) stmt.getLong(0).toInt() else 0
        }
    }

    private inline fun <T> withStmt(sql: String, block: (SQLiteStatement) -> T): T {
        val stmt = conn.prepare(sql)
        return try {
            block(stmt)
        } finally {
            stmt.close()
        }
    }

    private inline fun <T> withBoundStmt(sql: String, args: List<Any>, block: (SQLiteStatement) -> T): T {
        return withStmt(sql) { stmt ->
            args.forEachIndexed { idx, arg ->
                val bindIndex = idx + 1
                when (arg) {
                    is Long -> stmt.bindLong(bindIndex, arg)
                    is Int -> stmt.bindLong(bindIndex, arg.toLong())
                    else -> stmt.bindText(bindIndex, arg.toString())
                }
            }
            block(stmt)
        }
    }

    override fun close() {
        synchronized(lock) {
            conn.close()
        }
    }

    private data class PoemRow(
        val id: Int,
        val collection: String,
        val dynasty: String,
        val title: String,
        val author: String,
        val rhythmic: String,
        val section: String,
        val paragraphsJson: String,
        val notesJson: String,
        val prologue: String,
        val tagsJson: String,
        val preview: String,
        val isDuplicate: Boolean
    )

    private data class FtsBuildResult(
        val matchExpr: String,
        val terms: List<String>,
        val isSingleChar: Boolean
    )

    companion object {
        private const val POEM_COLS =
            "p.id, p.collection, p.dynasty, p.title_s, p.author_s, p.rhythmic_s, p.section_s, p.paragraphs_s, p.notes_s, p.prologue_s, p.tags_s, p.preview_s, p.is_duplicate_edition"

        private val CI_COLLECTIONS = setOf("宋词三百首", "全宋词", "南唐二主词", "花间集")
        private val TERM_SPLIT_REGEX = Regex("[\\s,，。；;、·/｜|]+")
        private val BIO_SPLIT_REGEX = Regex("(?<=[。！？；）」』》])\\s+|\\s{2,}|\\r?\\n+")
        private val BIO_NORM_REGEX = Regex("[《》「」『』\\s]")

        private val SCOPE_PREFIX = mapOf(
            "title" to "title_seg",
            "author" to "author_seg",
            "rhythmic" to "rhythmic_seg",
            "body" to "body_seg"
        )

        private fun isHan(cp: Int): Boolean {
            return (cp in 0x4E00..0x9FFF) ||
                (cp in 0x3400..0x4DBF) ||
                (cp in 0xF900..0xFAFF) ||
                (cp in 0x20000..0x2CEAF)
        }

        private fun segmentForFts(input: String): List<String> {
            val tokens = ArrayList<String>()
            val wordBuf = StringBuilder()
            var i = 0
            while (i < input.length) {
                val cp = input.codePointAt(i)
                i += Character.charCount(cp)
                when {
                    isHan(cp) -> {
                        if (wordBuf.isNotEmpty()) {
                            tokens.add(wordBuf.toString())
                            wordBuf.setLength(0)
                        }
                        tokens.add(String(Character.toChars(cp)))
                    }
                    Character.isLetterOrDigit(cp) -> {
                        wordBuf.appendCodePoint(cp)
                    }
                    else -> {
                        if (wordBuf.isNotEmpty()) {
                            tokens.add(wordBuf.toString())
                            wordBuf.setLength(0)
                        }
                    }
                }
            }
            if (wordBuf.isNotEmpty()) {
                tokens.add(wordBuf.toString())
            }
            return tokens
        }

        private fun buildFtsQuery(rawQuery: String, scope: String): FtsBuildResult {
            val cleaned = rawQuery.trim()
            if (cleaned.isEmpty()) return FtsBuildResult("", emptyList(), false)

            val rawTerms = cleaned.split(TERM_SPLIT_REGEX).map { it.trim() }.filter { it.isNotEmpty() }.take(8)
            val prefix = SCOPE_PREFIX[scope]?.let { "$it:" } ?: ""
            val exprs = ArrayList<String>()
            val keptTerms = ArrayList<String>()
            var totalTokens = 0

            for (term in rawTerms) {
                val tokens = segmentForFts(term).map { it.replace("\"", "") }.filter { it.isNotEmpty() }
                if (tokens.isEmpty()) continue
                totalTokens += tokens.size
                keptTerms.add(term.replace("\"", ""))
                if (tokens.size == 1) {
                    exprs.add("$prefix\"${tokens[0]}\"")
                } else {
                    exprs.add("$prefix\"${tokens.joinToString(" ")}\"")
                }
            }

            return FtsBuildResult(
                matchExpr = exprs.joinToString(" AND "),
                terms = keptTerms,
                isSingleChar = exprs.size == 1 && totalTokens == 1
            )
        }

        private fun dedupBioText(raw: String): String {
            if (raw.isBlank()) return ""
            val parts = raw.split(BIO_SPLIT_REGEX).map { it.trim() }.filter { it.isNotEmpty() }
            val seen = HashSet<String>()
            val out = ArrayList<String>()
            for (p in parts) {
                val norm = p.replace(BIO_NORM_REGEX, "")
                if (seen.add(norm)) {
                    out.add(p)
                }
            }
            return out.joinToString("\n")
        }

        private fun elapsedMs(startNs: Long): Double {
            val ms = (System.nanoTime() - startNs) / 1_000_000.0
            return kotlin.math.round(ms * 10.0) / 10.0
        }

        private fun jsonResponse(status: Int, body: String): WebResourceResponse {
            val bytes = body.toByteArray(Charsets.UTF_8)
            return WebResourceResponse(
                "application/json",
                "UTF-8",
                status,
                if (status == 200) "OK" else "Error",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream(bytes)
            )
        }

        private fun jsonError(status: Int, msg: String): WebResourceResponse {
            val obj = JSONObject().put("error", msg)
            return jsonResponse(status, obj.toString())
        }
    }
}
