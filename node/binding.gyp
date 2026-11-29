{
  "targets": [
    {
      'target_name': 'rekordbox-reader',
      'sources': [
        'rekordbox-reader.cpp'
      ],
      'include_dirs': ["<!@(node -p \"require('node-addon-api').include\")", "../src"],
      'dependencies': ["<!(node -p \"require('node-addon-api').gyp\")"],
        "defines": [
          "_GNU_SOURCE"
        ],
        "cflags!": [
          "-fno-exceptions"
        ],
        "cflags_cc!": [
          "-fno-exceptions"
        ],
        "conditions": [
          ["OS=='mac'", {
            "xcode_settings": {
              "GCC_ENABLE_CPP_EXCEPTIONS": "YES",
              "CLANG_CXX_LANGUAGE_STANDARD": "c++20",
              "MACOSX_DEPLOYMENT_TARGET": "12.0"
            }
          }]
        ]
      }
  ]
}
