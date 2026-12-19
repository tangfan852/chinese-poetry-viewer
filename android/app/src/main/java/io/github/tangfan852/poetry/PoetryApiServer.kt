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
import kotlin.math.round
import kotlin.random.Random

class PoetryApiServer(dbFile: File) : AutoCloseable {

    private data class ColRange(val minId: Int, val maxId: Int) {
        val span: Int get() = maxId - minId + 1
    }

    private val lock = Any()
    private val conn: SQLiteConnection = BundledSQLiteDriver().open(dbFile.absolutePath)
    private val overviewJson: String
    private val totalPrimary: Int
    private val totalAll: Int
    private val maxPoemId: Int
    private val collectionCountMap: Map<String, Int>
    private val dynastyCountMap: Map<String, Int>
    private val rangeCache = HashMap<String, ColRange?>()

    init {
        // Read-only memory-mapped I/O + zero table scans on cold startup (<0.5ms init)
        execPragma("PRAGMA query_only = ON")
        execPragma("PRAGMA temp_store = MEMORY")
        execPragma("PRAGMA mmap_size = 268435456")

        overviewJson = querySingleText("SELECT value FROM meta_stats WHERE key = 'overview'") ?: "{}"
        val overviewObj = JSONObject(overviewJson)
        totalPrimary = overviewObj.optInt("totalPrimary", 0)
        totalAll = overviewObj.optInt("totalAll", 0)
        maxPoemId = overviewObj.optInt("maxPoemId", 0)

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
    }

    /** Generates inline window.__BOOT__ JSON so First Paint renders with 0 XHR round-trips. */
    fun buildBootPayloadJson(appVersion: String): String {
        val recJson = synchronized(lock) {
            buildRecommendationObj("any", "featured", emptySet())?.toString() ?: "null"
        }
        val raw = "{\"version\":\"$appVersion\",\"stats\":$overviewJson,\"rec\":$recJson}"
        return raw.replace("<", "\\u003c")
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
                        val id = path.removePrefix("/api/poems/").toIntOrNull()
                        if (id == null) jsonError(400, "Invalid poem ID") else handlePoemById(id)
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

    private fun execPragma(sql: String) {
        try {
            withStmt(sql) { it.step() }
        } catch (_: Exception) {
        }
    }

    /** O(log N) twin-subquery B-tree leaf seek on idx_poems_collection(collection, id). */
    private fun getCollectionRange(collection: String): ColRange? {
        if (rangeCache.containsKey(collection)) return rangeCache[collection]
        var res: ColRange? = null
        withStmt(
            "SELECT (SELECT MIN(id) FROM poems WHERE collection = ?), (SELECT MAX(id) FROM poems WHERE collection = ?)"
        ) { stmt ->
            stmt.bindText(1, collection)
            stmt.bindText(2, collection)
            if (stmt.step() && !stmt.isNull(0) && !stmt.isNull(1)) {
                val mn = stmt.getLong(0).toInt()
                val mx = stmt.getLong(1).toInt()
                if (mx >= mn) res = ColRange(mn, mx)
            }
        }
        rangeCache[collection] = res
        return res
    }

    private fun pickFromCollections(
        cols: List<String>,
        excludeSet: Set<Int>,
        maxLen: Int,
        predicate: ((PoemRow) -> Boolean)? = null
    ): PoemRow? {
        val ranges = cols.mapNotNull { getCollectionRange(it) }.filter { it.span > 0 }
        if (ranges.isEmpty()) return null
        val totalSpan = ranges.sumOf { it.span }

        for (attempt in 0 until 16) {
            var ticket = Random.nextInt(totalSpan)
            var targetId = ranges[0].minId
            for (r in ranges) {
                if (ticket < r.span) {
                    targetId = r.minId + ticket
                    break
                }
                ticket -= r.span
            }
            if (excludeSet.contains(targetId) && attempt < 12) continue
            val row = getPoemById(targetId) ?: continue
            if (predicate != null && !predicate(row) && attempt < 15) continue
            if (maxLen <= 0 || row.paragraphsJson.length <= maxLen || attempt == 15) {
                return row
            }
        }
        return null
    }

    private fun pickFromLargeCollection(collection: String, excludeSet: Set<Int>): PoemRow? {
        val range = getCollectionRange(collection) ?: return null
        for (attempt in 0 until 5) {
            val probe = range.minId + Random.nextInt(range.span)
            var candidate: PoemRow? = null
            withStmt("SELECT $POEM_COLS FROM poems p WHERE p.collection = ? AND p.id >= ? LIMIT 1") { stmt ->
                stmt.bindText(1, collection)
                stmt.bindLong(2, probe.toLong())
                if (stmt.step()) candidate = readPoemRow(stmt)
            }
            if (candidate != null && (!excludeSet.contains(candidate!!.id) || attempt == 4)) {
                return candidate
            }
        }
        return null
    }

    private fun buildRecommendationObj(genre: String, pool: String, excludeSet: Set<Int>): JSONObject? {
        val pickedGenre = if (genre == "any") (if (Random.nextBoolean()) "shi" else "ci") else genre
        var row: PoemRow? = when {
            pool == "all" ->
                if (pickedGenre == "shi") pickFromLargeCollection(if (Random.nextBoolean()) "全唐诗" else "全宋诗", excludeSet)
                else pickFromLargeCollection("全宋词", excludeSet)
            pickedGenre == "shi" -> pickFromCollections(SHI_FEATURED_COLS, excludeSet, 2400)
            else -> {
                val firstPool = if (Random.nextDouble() < 0.25) listOf("花间集") else CI_CORE_COLS
                val isCiRow: (PoemRow) -> Boolean = { it.rhythmic.isNotEmpty() || it.collection != "纳兰性德" }
                pickFromCollections(firstPool, excludeSet, 2400, isCiRow)
                    ?: pickFromCollections(listOf("宋词三百首", "南唐二主词"), excludeSet, 2400)
            }
        }
        if (row == null) row = pickFromCollections(ANTHOLOGY_COLS, excludeSet, 0)
        val finalRow = row ?: return null

        val isCi = pickedGenre == "ci" || finalRow.rhythmic.isNotEmpty() || CI_COLLECTIONS.contains(finalRow.collection)
        return buildPoemDetailJson(finalRow)
            .put("genre", if (isCi) "ci" else "shi")
            .put("genreLabel", if (isCi) "词" else "诗")
            .put("pool", pool)
    }

    private fun handleRecommend(uri: Uri): WebResourceResponse {
        val g = uri.getQueryParameter("genre") ?: "any"
        val genre = if (g == "shi" || g == "ci") g else "any"
        val pool = if (uri.getQueryParameter("pool") == "all") "all" else "featured"
        val excludeSet = HashSet<Int>()
        (uri.getQueryParameter("exclude") ?: "").split(',').take(40).forEach { token ->
            token.trim().toIntOrNull()?.let { if (it > 0) excludeSet.add(it) }
        }
        val payload = buildRecommendationObj(genre, pool, excludeSet)
            ?: return jsonError(404, "No recommendation available")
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

        if (collection.isNotEmpty() && dynasty.isEmpty()) {
            row = pickFromCollections(listOf(collection), emptySet(), 0)
        } else if (collection.isNotEmpty() || dynasty.isNotEmpty()) {
            val conds = ArrayList<String>()
            val args = ArrayList<Any>()
            if (collection.isEmpty()) conds.add("p.is_duplicate_edition = 0")
            if (collection.isNotEmpty()) { conds.add("p.collection = ?"); args.add(collection) }
            if (dynasty.isNotEmpty()) { conds.add("p.dynasty = ?"); args.add(dynasty) }
            val whereSql = conds.joinToString(" AND ")
            val cnt = queryCount("SELECT COUNT(*) FROM poems p WHERE $whereSql", args)
            if (cnt > 0) {
                val qArgs = ArrayList<Any>(args).apply { add(Random.nextInt(min(cnt, 50000)).toLong()) }
                withBoundStmt("SELECT $POEM_COLS FROM poems p WHERE $whereSql LIMIT 1 OFFSET ?", qArgs) { stmt ->
                    if (stmt.step()) row = readPoemRow(stmt)
                }
            }
        } else if (mode != "all") {
            row = pickFromCollections(ANTHOLOGY_COLS, emptySet(), 0)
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
        val page = max(1, min(1_000_000, uri.getQueryParameter("page")?.toIntOrNull() ?: 1))
        val pageSize = min(50, max(1, uri.getQueryParameter("pageSize")?.toIntOrNull() ?: 20))
        val offset = (page - 1L) * pageSize.toLong()

        val dedupOnly = collection.isEmpty() && !includeEditions
        val conds = ArrayList<String>()
        val params = ArrayList<Any>()

        if (dedupOnly) conds.add("p.is_duplicate_edition = 0")
        if (collection.isNotEmpty()) { conds.add("p.collection = ?"); params.add(collection) }
        if (dynasty.isNotEmpty()) { conds.add("p.dynasty = ?"); params.add(dynasty) }
        if (author.isNotEmpty()) { conds.add("p.author_s = ?"); params.add(author) }
        if (rhythmic.isNotEmpty()) { conds.add("p.rhythmic_s = ?"); params.add(rhythmic) }

        val itemsArr = JSONArray()
        var total = 0
        var totalCapped = false
        val highlightArr = JSONArray()

        if (q.isNotEmpty()) {
            val fts = buildFtsQuery(q, scope)
            if (fts.matchExpr.isEmpty()) {
                return jsonResponse(
                    200,
                    JSONObject()
                        .put("items", itemsArr)
                        .put("total", 0)
                        .put("totalCapped", false)
                        .put("page", page)
                        .put("pageSize", pageSize)
                        .put("highlightTerms", highlightArr)
                        .put("authorBio", JSONObject.NULL)
                        .put("elapsedMs", elapsedMs(startNs))
                        .toString()
                )
            }

            fts.terms.forEach { highlightArr.put(it) }
            val whereClause = (listOf("poems_fts MATCH ?") + conds).joinToString(" AND ")
            val ftsParams = ArrayList<Any>(params.size + 1).apply { add(fts.matchExpr); addAll(params) }
            val orderClause = if (fts.isSingleChar) "" else "ORDER BY bm25(poems_fts, 10.0, 8.0, 6.0, 1.0)"
            val listArgs = ArrayList<Any>(ftsParams).apply { add(pageSize.toLong()); add(offset) }

            withBoundStmt(
                "SELECT $POEM_COLS FROM poems_fts JOIN poems p ON p.id = poems_fts.rowid WHERE $whereClause $orderClause LIMIT ? OFFSET ?",
                listArgs
            ) { stmt ->
                while (stmt.step()) itemsArr.put(poemRowToJson(readPoemRow(stmt)))
            }

            val rawCount = queryCount(
                "SELECT COUNT(*) FROM (SELECT 1 FROM poems_fts JOIN poems p ON p.id = poems_fts.rowid WHERE $whereClause LIMIT 10001)",
                ftsParams
            )
            total = min(10000, rawCount)
            totalCapped = rawCount > 10000
        } else {
            val whereSql = if (conds.isNotEmpty()) "WHERE ${conds.joinToString(" AND ")}" else ""
            val listArgs = ArrayList<Any>(params).apply { add(pageSize.toLong()); add(offset) }

            withBoundStmt("SELECT $POEM_COLS FROM poems p $whereSql ORDER BY p.id ASC LIMIT ? OFFSET ?", listArgs) { stmt ->
                while (stmt.step()) itemsArr.put(poemRowToJson(readPoemRow(stmt)))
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
        return jsonResponse(
            200,
            JSONObject()
                .put("items", itemsArr)
                .put("total", total)
                .put("totalCapped", totalCapped)
                .put("page", page)
                .put("pageSize", pageSize)
                .put("highlightTerms", highlightArr)
                .put("authorBio", authorBioObj ?: JSONObject.NULL)
                .put("elapsedMs", elapsedMs(startNs))
                .toString()
        )
    }

    private fun handleAuthors(uri: Uri, startNs: Long): WebResourceResponse {
        val q = (uri.getQueryParameter("q") ?: "").trim()
        val dynasty = (uri.getQueryParameter("dynasty") ?: "").trim()
        val hasBioOnly = uri.getQueryParameter("has_bio") == "1"
        val page = max(1, min(1_000_000, uri.getQueryParameter("page")?.toIntOrNull() ?: 1))
        val pageSize = min(60, max(1, uri.getQueryParameter("pageSize")?.toIntOrNull() ?: 36))
        val offset = (page - 1L) * pageSize.toLong()

        val conds = ArrayList<String>().apply { add("poem_count > 0") }
        val params = ArrayList<Any>()
        if (q.isNotEmpty()) { conds.add("name_s LIKE ? ESCAPE '\\'"); params.add("%${escapeLikePattern(q)}%") }
        if (dynasty.isNotEmpty()) { conds.add("dynasty = ?"); params.add(dynasty) }
        if (hasBioOnly) conds.add("bio_s != ''")

        val whereSql = conds.joinToString(" AND ")
        val listArgs = ArrayList<Any>(params).apply { add(pageSize.toLong()); add(offset) }
        val items = JSONArray()

        withBoundStmt(
            "SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE $whereSql ORDER BY poem_count DESC LIMIT ? OFFSET ?",
            listArgs
        ) { stmt ->
            while (stmt.step()) {
                val name = stmt.getText(0)
                val dyn = stmt.getText(1)
                items.put(
                    JSONObject()
                        .put("name", name)
                        .put("nameKey", name)
                        .put("dynasty", dyn)
                        .put("dynastyKey", dyn)
                        .put("bio", dedupBioText(stmt.getText(2)))
                        .put("poemCount", stmt.getLong(3).toInt())
                )
            }
        }

        return jsonResponse(
            200,
            JSONObject()
                .put("items", items)
                .put("total", queryCount("SELECT COUNT(*) FROM authors WHERE $whereSql", params))
                .put("page", page)
                .put("pageSize", pageSize)
                .put("elapsedMs", elapsedMs(startNs))
                .toString()
        )
    }

    private fun buildPoemDetailJson(row: PoemRow): JSONObject {
        val poemObj = poemRowToJson(row)
        if (row.prologue.isEmpty() && row.collection == "唐诗三百首") {
            withStmt(
                "SELECT prologue_s FROM poems WHERE collection = '水墨唐诗' AND author_s = ? AND title_s = ? AND prologue_s != '' LIMIT 1"
            ) { stmt ->
                stmt.bindText(1, row.author)
                stmt.bindText(2, row.title)
                if (stmt.step()) {
                    val extra = stmt.getText(0)
                    if (extra.isNotEmpty()) poemObj.put("prologue", extra)
                }
            }
        }

        val relatedArr = JSONArray()
        if (row.author.isNotEmpty() && row.author != "佚名" && row.author != "无名氏") {
            withStmt(
                "SELECT id, title_s, author_s, dynasty, collection, rhythmic_s, preview_s FROM poems WHERE author_s = ? AND is_duplicate_edition = 0 AND id != ? LIMIT 6"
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
            .put("authorBio", findBestAuthorBio(row.author, row.dynasty) ?: JSONObject.NULL)
            .put("relatedPoems", relatedArr)
    }

    private fun findBestAuthorBio(authorSimp: String, preferredDynasty: String): JSONObject? {
        if (authorSimp.isEmpty() || authorSimp == "佚名" || authorSimp == "无名氏") return null
        data class BioEntry(val name: String, val dynasty: String, val bio: String, val count: Int)
        val list = ArrayList<BioEntry>()
        withStmt("SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE name_s = ? ORDER BY poem_count DESC LIMIT 5") { stmt ->
            stmt.bindText(1, authorSimp)
            while (stmt.step()) {
                list.add(BioEntry(stmt.getText(0), stmt.getText(1), dedupBioText(stmt.getText(2)), stmt.getLong(3).toInt()))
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

    private fun readPoemRow(stmt: SQLiteStatement) = PoemRow(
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

    private fun poemRowToJson(row: PoemRow) = JSONObject()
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

    private fun safeJsonArray(raw: String): JSONArray =
        if (raw.isEmpty()) JSONArray() else try { JSONArray(raw) } catch (_: Exception) { JSONArray() }

    private fun querySingleText(sql: String): String? =
        withStmt(sql) { stmt -> if (stmt.step()) stmt.getText(0) else null }

    private fun queryCount(sql: String, args: List<Any>): Int =
        withBoundStmt(sql, args) { stmt -> if (stmt.step()) stmt.getLong(0).toInt() else 0 }

    private inline fun <T> withStmt(sql: String, block: (SQLiteStatement) -> T): T {
        val stmt = conn.prepare(sql)
        return try { block(stmt) } finally { stmt.close() }
    }

    private inline fun <T> withBoundStmt(sql: String, args: List<Any>, block: (SQLiteStatement) -> T): T {
        return withStmt(sql) { stmt ->
            args.forEachIndexed { idx, arg ->
                val i = idx + 1
                when (arg) {
                    is Long -> stmt.bindLong(i, arg)
                    is Int -> stmt.bindLong(i, arg.toLong())
                    else -> stmt.bindText(i, arg.toString())
                }
            }
            block(stmt)
        }
    }

    override fun close() {
        synchronized(lock) { conn.close() }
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

    private data class FtsBuildResult(val matchExpr: String, val terms: List<String>, val isSingleChar: Boolean)

    companion object {
        private const val POEM_COLS =
            "p.id, p.collection, p.dynasty, p.title_s, p.author_s, p.rhythmic_s, p.section_s, p.paragraphs_s, p.notes_s, p.prologue_s, p.tags_s, p.preview_s, p.is_duplicate_edition"

        private val SHI_FEATURED_COLS = listOf("唐诗三百首", "水墨唐诗", "曹操诗集", "诗经")
        private val CI_CORE_COLS = listOf("宋词三百首", "南唐二主词", "纳兰性德")
        private val ANTHOLOGY_COLS = listOf(
            "唐诗三百首", "宋词三百首", "水墨唐诗", "诗经", "楚辞",
            "花间集", "南唐二主词", "纳兰性德", "曹操诗集", "幽梦影"
        )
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

        private fun isHan(cp: Int): Boolean =
            (cp in 0x4E00..0x9FFF) || (cp in 0x3400..0x4DBF) || (cp in 0xF900..0xFAFF) || (cp in 0x20000..0x2CEAF)

        private fun segmentForFts(input: String): List<String> {
            val tokens = ArrayList<String>()
            val wordBuf = StringBuilder()
            var i = 0
            while (i < input.length) {
                val cp = input.codePointAt(i)
                i += Character.charCount(cp)
                when {
                    isHan(cp) -> {
                        if (wordBuf.isNotEmpty()) { tokens.add(wordBuf.toString()); wordBuf.setLength(0) }
                        tokens.add(String(Character.toChars(cp)))
                    }
                    Character.isLetterOrDigit(cp) -> wordBuf.appendCodePoint(cp)
                    else -> if (wordBuf.isNotEmpty()) { tokens.add(wordBuf.toString()); wordBuf.setLength(0) }
                }
            }
            if (wordBuf.isNotEmpty()) tokens.add(wordBuf.toString())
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
                exprs.add("$prefix\"${tokens.joinToString(" ")}\"")
            }
            return FtsBuildResult(exprs.joinToString(" AND "), keptTerms, exprs.size == 1 && totalTokens == 1)
        }

        private fun escapeLikePattern(raw: String): String =
            raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

        private fun dedupBioText(raw: String): String {
            if (raw.isBlank()) return ""
            val seen = HashSet<String>()
            val out = ArrayList<String>()
            for (p in raw.split(BIO_SPLIT_REGEX).map { it.trim() }.filter { it.isNotEmpty() }) {
                if (seen.add(p.replace(BIO_NORM_REGEX, ""))) out.add(p)
            }
            return out.joinToString("\n")
        }

        private fun elapsedMs(startNs: Long): Double = round(((System.nanoTime() - startNs) / 1_000_000.0) * 10.0) / 10.0

        private fun jsonResponse(status: Int, body: String): WebResourceResponse = WebResourceResponse(
            "application/json",
            "UTF-8",
            status,
            if (status == 200) "OK" else "Error",
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(body.toByteArray(Charsets.UTF_8))
        )

        private fun jsonError(status: Int, message: String): WebResourceResponse =
            jsonResponse(status, JSONObject().put("error", message).toString())
    }
}
