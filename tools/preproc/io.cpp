#include "preproc.h"
#include "io.h"
#include <string>
#include <cerrno>
#include <cstring>

std::string ResolveOverlayPath(const std::string &path)
{
    if (g_overlayDir.empty() || path.empty())
        return path;
    if (path[0] == '/' || path[0] == '\\' || (path.size() >= 2 && path[1] == ':'))
        return path;

    std::string candidate = g_overlayDir;
    char last = candidate[candidate.size() - 1];
    if (last != '/' && last != '\\')
        candidate += '/';
    candidate += path;

    FILE *probe = std::fopen(candidate.c_str(), "rb");
    if (probe != NULL)
    {
        std::fclose(probe);
        return candidate;
    }
    return path;
}

char *ReadFileToBuffer(const char *filename, bool isStdin, long *size)
{
    FILE *fp;
    std::string resolved;
    const char *openPath = filename;
    if (isStdin)
        fp = stdin;
    else
    {
        resolved = ResolveOverlayPath(filename);
        openPath = resolved.c_str();
        fp = std::fopen(openPath, "rb");
    }

    if (fp == NULL)
        FATAL_ERROR("Failed to open \"%s\" for reading.\n", openPath);

    *size = 0;
    char *buffer = (char *)malloc(CHUNK_SIZE + 1);
    if (buffer == NULL) {
        FATAL_ERROR("Failed to allocate memory to process file \"%s\"!", filename);
    }

    std::size_t numAllocatedBytes = CHUNK_SIZE + 1;
    std::size_t bufferOffset = 0;
    std::size_t count;

    while ((count = std::fread(buffer + bufferOffset, 1, CHUNK_SIZE, fp)) != 0) {
        if (!std::ferror(fp)) {
            *size += count;

            if (std::feof(fp)) {
                break;
            }

            numAllocatedBytes += CHUNK_SIZE;
            bufferOffset += CHUNK_SIZE;
            buffer = (char *)realloc(buffer, numAllocatedBytes);
            if (buffer == NULL) {
                FATAL_ERROR("Failed to allocate memory to process file \"%s\"!", filename);
            }
        } else {
            FATAL_ERROR("Failed to read \"%s\". (error: %s)", filename, std::strerror(errno));
        }
    }

    buffer[*size] = 0;

    std::fclose(fp);
    return buffer;
}
