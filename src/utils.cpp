#include "utils.h"

#include <unistd.h>
#include <limits.h>
#include <sys/stat.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <ctime>
#include <fstream>
#include <random>
#include <sstream>

// 生成指定字节数的随机十六进制字符串（用作密码盐值）
std::string randomHex(size_t bytes)
{
    static thread_local std::mt19937_64 rng(std::random_device{}());
    static const char hex[] = "0123456789abcdef";
    std::uniform_int_distribution<unsigned long long> dist;
    std::string out;
    out.reserve(bytes * 2);
    while (out.size() < bytes * 2)
    {
        unsigned long long v = dist(rng);
        for (int i = 0; i < 16 && out.size() < bytes * 2; ++i)
        {
            out.push_back(hex[(v >> (i * 4)) & 0xFULL]);
        }
    }
    return out;
}

// 读取静态文件
std::string readFile(const std::string& path)
{
    std::ifstream file(path, std::ios::binary);
    if (!file.is_open())
    {
        return "";
    }
    std::stringstream buffer;
    buffer << file.rdbuf();
    return buffer.str();
}

// 获取 static 目录的绝对路径（基于可执行文件位置，避免依赖启动目录）
std::string getStaticDir()
{
    char buf[PATH_MAX];
    ssize_t len = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    if (len == -1)
    {
        return "static";
    }
    buf[len] = '\0';
    std::string exe(buf);
    size_t pos = exe.find_last_of('/');
    std::string binDir = (pos == std::string::npos) ? "." : exe.substr(0, pos);
    // 可执行文件位于 <root>/bin/，static 目录位于 <root>/static
    return binDir + "/../static";
}

// 确保目录存在（递归创建，等价于 mkdir -p）
void ensureDir(const std::string& path)
{
    if (path.empty()) return;
    std::string cur;
    size_t start = 0;
    if (path[0] == '/')
    {
        cur = "/";
        start = 1;
    }
    while (start <= path.size())
    {
        size_t pos = path.find('/', start);
        std::string part = path.substr(start, pos == std::string::npos ? std::string::npos : pos - start);
        if (!part.empty())
        {
            if (!cur.empty() && cur.back() != '/') cur += '/';
            cur += part;
            mkdir(cur.c_str(), 0755); // 已存在时返回 -1，直接忽略
        }
        if (pos == std::string::npos) break;
        start = pos + 1;
    }
}

// 字符串转小写
std::string toLower(std::string s)
{
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c){ return std::tolower(c); });
    return s;
}

// 去除字符串首尾空白
std::string trim(const std::string& s)
{
    size_t first = s.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return "";
    size_t last = s.find_last_not_of(" \t\r\n");
    return s.substr(first, last - first + 1);
}

// 校验是否为合法的十六进制颜色（#RRGGBB）
bool isValidHexColor(const std::string& c)
{
    if (c.size() != 7 || c[0] != '#') return false;
    for (size_t i = 1; i < c.size(); ++i)
    {
        char ch = c[i];
        bool ok = (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
        if (!ok) return false;
    }
    return true;
}

// 根据文件名返回 MIME 类型
std::string mimeTypeFromFilename(const std::string& filename)
{
    std::string ext;
    size_t dot = filename.find_last_of('.');
    if (dot != std::string::npos)
        ext = toLower(filename.substr(dot));

    if (ext == ".png")  return "image/png";
    if (ext == ".jpg" || ext == ".jpeg") return "image/jpeg";
    if (ext == ".gif")  return "image/gif";
    if (ext == ".webp") return "image/webp";
    if (ext == ".bmp")  return "image/bmp";
    return "application/octet-stream";
}

// 校验扩展名是否为允许上传的图片格式
bool isAllowedImageExt(const std::string& filename)
{
    std::string ext;
    size_t dot = filename.find_last_of('.');
    if (dot == std::string::npos)
        return false;
    ext = toLower(filename.substr(dot));
    return ext == ".png" || ext == ".jpg" || ext == ".jpeg" ||
           ext == ".gif" || ext == ".webp" || ext == ".bmp";
}

// 获取客户端 IP：优先 Nginx 透传的 X-Real-IP，其次 X-Forwarded-For 的第一个，最后直连地址
std::string getClientIp(const crow::request& req)
{
    std::string real = trim(req.get_header_value("X-Real-IP"));
    if (!real.empty()) return real;

    std::string forwarded = req.get_header_value("X-Forwarded-For");
    if (!forwarded.empty())
    {
        size_t comma = forwarded.find(',');
        std::string first = trim(comma == std::string::npos ? forwarded : forwarded.substr(0, comma));
        if (!first.empty()) return first;
    }

    return req.remote_ip_address;
}

// 生成唯一文件名：时间戳 + 原始扩展名
std::string generateImageName(const std::string& originalName)
{
    std::string ext;
    size_t dot = originalName.find_last_of('.');
    if (dot != std::string::npos)
        ext = toLower(originalName.substr(dot));
    auto now = std::chrono::system_clock::now().time_since_epoch().count();
    return std::to_string(now) + ext;
}

// 生成按日期分组的图片相对路径：YYYY/MM/YYYYMMDD-HHMMSS-<随机8位>.<ext>
std::string generateImageRelPath(const std::string& originalName)
{
    std::string ext = ".png";
    size_t dot = originalName.find_last_of('.');
    if (dot != std::string::npos && isAllowedImageExt(originalName))
        ext = toLower(originalName.substr(dot));

    std::time_t now = std::time(nullptr);
    std::tm local{};
#if defined(_WIN32)
    localtime_s(&local, &now);
#else
    localtime_r(&now, &local);
#endif
    char stamp[32] = {0};
    std::strftime(stamp, sizeof(stamp), "%Y/%m/%Y%m%d-%H%M%S", &local);

    return std::string(stamp) + "-" + randomHex(4) + ext;
}

// 单段路径白名单：字母数字、横线、下划线、点；拒绝以点开头（含 "." 与 ".."）
static bool isSafePathSegment(const std::string& seg)
{
    if (seg.empty() || seg.size() > 180 || seg[0] == '.' || seg == "..") return false;
    for (unsigned char c : seg)
    {
        bool ok = std::isalnum(c) || c == '-' || c == '_' || c == '.';
        if (!ok) return false;
    }
    return true;
}

// /uploads/<path> 只放行两种形态：旧版扁平文件名，或新版 YYYY/MM/文件名
bool isSafeUploadRelPath(const std::string& rel)
{
    if (rel.empty() || rel.size() > 240 || rel.find('\\') != std::string::npos) return false;

    size_t pos = 0;
    int parts = 0;
    while (true)
    {
        size_t slash = rel.find('/', pos);
        std::string seg = rel.substr(pos, slash == std::string::npos ? std::string::npos : slash - pos);
        if (!isSafePathSegment(seg)) return false;
        if (++parts > 3) return false;
        if (slash == std::string::npos) break;
        pos = slash + 1;
    }
    return parts == 1 || parts == 3;
}

// 从 multipart part 中提取原始文件名（来自 Content-Disposition）
std::string getUploadFilename(const crow::multipart::part& p)
{
    auto it = p.headers.find("Content-Disposition");
    if (it != p.headers.end())
    {
        auto pit = it->second.params.find("filename");
        if (pit != it->second.params.end())
            return pit->second;
    }
    return "";
}

// 净化上传文件名：只保留最后一段路径，去掉控制字符与 Windows/URL 敏感字符，
// 并限制在 180 字节内（截断时回退到 UTF-8 边界，避免中文文件名变乱码）。
std::string sanitizeFileName(const std::string& name)
{
    std::string s = name;
    size_t slash = s.find_last_of("/\\");
    if (slash != std::string::npos) s = s.substr(slash + 1);

    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s)
    {
        if (c < 0x20 || c == 0x7f) continue;
        if (c == '<' || c == '>' || c == ':' || c == '"' ||
            c == '|' || c == '?' || c == '*')
        {
            out.push_back('_');
        }
        else
        {
            out.push_back(static_cast<char>(c));
        }
    }

    // 去掉开头的点与空白，避免生成隐藏文件
    size_t begin = out.find_first_not_of(" .");
    if (begin == std::string::npos) return "file";
    out = out.substr(begin);

    if (out.size() > 180)
    {
        size_t cut = 180;
        while (cut > 0 && (static_cast<unsigned char>(out[cut]) & 0xC0) == 0x80) --cut;
        out = out.substr(0, cut);
    }
    return out.empty() ? "file" : out;
}

// URL 编码（保留 RFC 3986 未保留字符）
std::string urlEncode(const std::string& s)
{
    static const char hex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(s.size() * 3);
    for (unsigned char c : s)
    {
        bool safe = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                    (c >= '0' && c <= '9') || c == '-' || c == '_' ||
                    c == '.' || c == '~';
        if (safe)
        {
            out.push_back(static_cast<char>(c));
        }
        else
        {
            out.push_back('%');
            out.push_back(hex[(c >> 4) & 0xF]);
            out.push_back(hex[c & 0xF]);
        }
    }
    return out;
}

// 辅助函数：给 response 添加 CORS 头（旧版 Crow 没有中间件）
void addCorsHeaders(crow::response& res)
{
    res.add_header("Access-Control-Allow-Origin", "*");
    res.add_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.add_header("Access-Control-Allow-Headers", "Content-Type");
}

// 返回一个 HTML 页面的响应
crow::response htmlResponse(const std::string& content)
{
    crow::response res(content);
    res.add_header("Content-Type", "text/html; charset=utf-8");
    return res;
}
